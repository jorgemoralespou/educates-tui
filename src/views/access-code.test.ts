import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { afterEach, describe, mock, test } from "node:test"
import { load } from "js-yaml"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** A screen wide and tall enough for a portal's whole YAML, its annotations unwrapped. */
const WHOLE = { columns: 4400, rows: 200 }

/** The fake event access code of the hand-made portal. */
const ACCESS_CODE = "fake-event-access-code" // betterleaks:allow
const MASK = "••••••••"

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string, size = { columns: 140, rows: 40 }) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore(scenario.context)
  let app: TestApp | undefined
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    platform: "darwin",
    quit: () => {},
    // runApp paints a redraw on the next turn, before the next key; the test app paints on a read.
    redraw: () => {
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, store }
}

/** Presses each key in turn. */
function press(app: TestApp, ...keys: string[]) {
  for (const key of keys) {
    app.press(key)
  }
}

/** The help line, the screen's last row. */
function helpLine(app: TestApp) {
  return (app.screen().at(-1) ?? "").trim()
}

/** The column of the details pane's left border: the second box on the explorer's top row. */
function detailsColumn(app: TestApp) {
  const top = app.screen()[1] ?? ""
  const corner = top.indexOf("╭", 1)
  assert.ok(corner > 0, "the explorer's top row has two boxes")
  return corner
}

/**
 * The rows the open tab shows below the tab row, with their indentation, inside the pane's
 * border and padding and short of the scroll bar's column.
 */
function tabRows(app: TestApp) {
  const left = detailsColumn(app)
  const screen = app.screen()
  const bottom = screen.findIndex((line, y) => y > 1 && line[left] === "╰")
  // The right border, the padding and the scroll bar's column.
  const right = (screen[1] ?? "").length - 3
  return screen.slice(4, bottom).map((line) => line.slice(left + 2, right).trimEnd())
}

/** The details pane's rows inside its border, without the scroll bar's thumb, with each run of spaces made one. */
function pane(app: TestApp) {
  const x = detailsColumn(app)
  return app
    .screen()
    .slice(2)
    .map((line) =>
      line
        .slice(x + 1)
        .replace(/[│┃]\s*$/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
}

type RecordedObject = WatchDocument["object"]

/** The recorded portal solo-io of healthy-install, as its list holds it. */
function recordedPortal(): RecordedObject {
  const file = new URL("../../test/fixtures/healthy-install/list-before.trainingportals.out", import.meta.url)
  const list = JSON.parse(readFileSync(file, "utf8")) as { items: RecordedObject[] }
  const portal = list.items.find((item) => item.metadata.name === "solo-io")
  assert.ok(portal)
  return portal
}

/**
 * The recorded portal with `code` as its event access code, in its spec and in the annotations
 * that repeat its spec.
 */
function withAccessCode(code: string): RecordedObject {
  const recorded = recordedPortal()
  const spec = { ...recorded.spec, portal: { ...(recorded.spec?.portal as Record<string, unknown>), password: code } }
  const applied = { apiVersion: recorded.apiVersion, kind: recorded.kind, metadata: { name: "solo-io" }, spec }
  const handled = { spec, metadata: { labels: { "educates-sites.educates.dev/site": "solo-io" } } }
  return {
    ...recorded,
    metadata: {
      ...recorded.metadata,
      annotations: {
        "kopf.zalando.org/last-handled-configuration": `${JSON.stringify(handled)}\n`,
        "kubectl.kubernetes.io/last-applied-configuration": `${JSON.stringify(applied)}\n`,
      },
      resourceVersion: "1",
    },
    spec,
  }
}

describe("a portal's event access code", () => {
  test("shows masked in the YAML tab, in the spec and the annotations, and nowhere on the screen", async () => {
    const { app, scenario } = await open("healthy-install", WHOLE)
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    press(app, "down", "4")
    assert.ok(!app.screen().join("\n").includes(ACCESS_CODE), "the screen shows the access code")
    assert.deepEqual(load(tabRows(app).join("\n")), withAccessCode(MASK))
  })

  test("shows masked in the portal's Status, with the key that reveals it, before the admin password", async () => {
    const { app, scenario } = await open("healthy-install")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    app.press("down")
    const rows = pane(app)
    const at = rows.indexOf("Sessions none")
    assert.deepEqual(rows.slice(at, at + 3), [
      "Sessions none",
      `Access code ${MASK} x reveals it`,
      `Admin password ${MASK} y copies it`,
    ])
    assert.ok(!app.screen().join("\n").includes(ACCESS_CODE))
  })

  test("shows as none in the Status of a portal that sets none, or sets it empty", async () => {
    const { app, scenario } = await open("healthy-install")
    app.press("down")
    assert.ok(pane(app).includes("Access code –"), pane(app).join("\n"))
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode("") })
    assert.ok(pane(app).includes("Access code –"), pane(app).join("\n"))
  })

  test("is not copied by y while it is masked", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    runner.on("pbcopy").returns("")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    // The access code is the field before the admin password, the last.
    press(app, "down", "tab", "end", "up", "y")
    await flush()
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("never reaches the store", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    const id = "TrainingPortal/solo-io"
    assert.ok(store.object(id), "the store holds the portal")
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    assert.ok(!held.includes(ACCESS_CODE), "the store holds the access code")
  })
})

/** The command line that reads the recorded portal solo-io whole, as x reads it. */
function portalRead(scenario: { line(args: readonly string[]): string }) {
  return scenario.line(["get", "trainingportals.training.educates.dev", "solo-io", "-o", "json"])
}

/** The reads of one portal by its name that the app ran, on any context, oldest first. */
function reads(runner: { started: readonly string[] }) {
  return runner.started.filter((line) => / get trainingportals\.training\.educates\.dev [^-]/.test(line))
}

/** The Status's Access code row. */
function accessCodeRow(app: TestApp) {
  return pane(app).find((row) => row.startsWith("Access code "))
}

describe("x on a portal's access code", () => {
  test("reads the portal at that moment and shows the code in its Status, and x again masks it", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    runner.on(portalRead(scenario)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    assert.deepEqual(reads(runner), [portalRead(scenario)], "one read of the portal")
    app.press("x")
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
    assert.deepEqual(reads(runner), [portalRead(scenario)], "masking reads nothing")
  })
})

describe("a revealed access code", () => {
  /** Opens healthy-install with the hand-made portal, its access code revealed on its Status. */
  async function revealed() {
    const opened = await open("healthy-install")
    const { app, runner, scenario } = opened
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    runner.on(portalRead(scenario)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    return opened
  }

  test("stays while the portal stays selected, across its tabs and the panes", async () => {
    const { app } = await revealed()
    press(app, "2", "1")
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    press(app, "shift+tab")
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`, "the tree has the focus, on the portal")
  })

  test("is what y copies from its field, which the message doesn't name", async () => {
    const { app, runner } = await revealed()
    runner.on("pbcopy").returns("")
    press(app, "end", "up", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: ACCESS_CODE }])
    assert.equal(helpLine(app), "Copied Access code.")
  })

  test("masks again when the selection leaves the portal, and coming back doesn't show it", async () => {
    const { app, runner, scenario } = await revealed()
    press(app, "shift+tab", "down", "up")
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
    assert.deepEqual(reads(runner), [portalRead(scenario)], "nothing is read again")
  })

  test("masks again when the strip is shown in its place", async () => {
    const { app } = await revealed()
    press(app, "shift+tab", "shift+tab")
    assert.equal(app.focused(), "strip/content")
    press(app, "tab")
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
  })
})

describe("a read of the access code still in flight", () => {
  /** Opens healthy-install with the hand-made portal, and x pressed on its Status, its read held back. */
  async function reading() {
    const opened = await open("healthy-install")
    const { app, runner, scenario } = opened
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    const read = runner.on(portalRead(scenario)).cue()
    press(app, "down", "tab", "x")
    await flush()
    assert.deepEqual(reads(runner), [portalRead(scenario)])
    const answer = async () => {
      read.print(JSON.stringify(withAccessCode(ACCESS_CODE)))
      read.end()
      await flush()
    }
    return { ...opened, answer }
  }

  test("shows the code once it ends", async () => {
    const { app, answer } = await reading()
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`, "masked while it is read")
    await answer()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
  })

  test("shows nothing once it ends after x again", async () => {
    const { app, answer } = await reading()
    app.press("x")
    await answer()
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
  })

  test("shows nothing once it ends after the selection left the portal and came back", async () => {
    const { app, answer } = await reading()
    press(app, "shift+tab", "down", "up")
    await answer()
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
    assert.ok(!app.screen().join("\n").includes(ACCESS_CODE))
  })
})

/** Fake inline credentials of the hand-made portal, which x never reveals. */
const ADMIN = "inline-admin-password" // betterleaks:allow
const ROBOT = "inline-robot-password" // betterleaks:allow
const CLIENT = "inline-robot-client-secret" // betterleaks:allow

/** The portal with `code` as its access code and the inline credentials, in its spec and its status. */
function withEverySecret(code: string, admin: string, robot: string, client: string): RecordedObject {
  const portal = withAccessCode(code)
  const inline = {
    credentials: { admin: { username: "educates", password: admin }, robot: { username: "robot", password: robot } },
    clients: { robot: { id: "robot-client", secret: client } },
  }
  return {
    ...portal,
    spec: { ...portal.spec, portal: { ...(portal.spec?.portal as Record<string, unknown>), ...inline } },
    status: { educates: { ...portal.status?.educates, ...inline } },
  }
}

describe("x in the help line", () => {
  test("shows on a portal's Status and YAML while it has an access code, within 100 columns", async () => {
    const { app, scenario } = await open("healthy-install", { columns: 100, rows: 30 })
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    press(app, "down", "tab")
    assert.equal(
      helpLine(app),
      "↑↓ field · ←→ tab · 1-4 tab · o open · y copy · x reveal · c context · ? keys · q quit",
      "the Status leaves Home and End to the full help",
    )
    app.press("4")
    assert.equal(
      helpLine(app),
      "↑↓ scroll · w wrap · ←→ tab · 1-4 tab · o open · y copy · x reveal · c context · ? keys · q quit",
    )
  })

  test("doesn't show on the tree, the Events and Pods tabs, or a portal without one, where x reads nothing", async () => {
    const { app, runner, scenario } = await open("healthy-install", { columns: 120, rows: 30 })
    runner.on(scenario.line(["get", "pods", "-n", "solo-io-ui", "-o", "json"])).returns('{"items": []}\n')
    runner.on(scenario.line(["get", "pods", "-n", "solo-io-ui", "--watch", "--output-watch-events", "-o", "json"])).hangs()
    press(app, "down", "tab")
    assert.ok(!helpLine(app).includes("x reveal"), "a portal without an access code")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    for (const keys of [["shift+tab"], ["tab", "2"], ["3"]]) {
      press(app, ...keys, "x")
      await flush()
      assert.ok(!helpLine(app).includes("x reveal"), helpLine(app))
    }
    assert.deepEqual(reads(runner), [])
  })
})

describe("x on an access code it can't read", () => {
  afterEach(() => mock.timers.reset())

  for (const { name, script } of [
    {
      name: "kubectl fails, even with the code in its stderr",
      script: (runner: FakeRunner, line: string) =>
        runner.on(line).fails(`error: it broke near "password": "${ACCESS_CODE}"\n`, 1),
    },
    {
      name: "kubectl prints the portal cut short",
      script: (runner: FakeRunner, line: string) =>
        runner.on(line).returns(JSON.stringify(withAccessCode(ACCESS_CODE)).slice(0, 4000)),
    },
    {
      name: "kubectl prints something other than JSON",
      script: (runner: FakeRunner, line: string) => runner.on(line).returns(`password: ${ACCESS_CODE}\n`),
    },
    {
      name: "the portal no longer sets one",
      script: (runner: FakeRunner, line: string) => runner.on(line).returns(JSON.stringify(recordedPortal())),
    },
  ]) {
    test(`says only that it couldn't read it when ${name}`, async () => {
      const { app, runner, scenario } = await open("healthy-install")
      scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
      script(runner, portalRead(scenario))
      press(app, "down", "tab", "x")
      await flush()
      assert.equal(helpLine(app), "Couldn't read the access code of solo-io.")
      assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
      assert.ok(!app.screen().join("\n").includes(ACCESS_CODE))
    })
  }

  test("says so in the help line for 3 seconds, which bring the keys back", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { app, runner, scenario } = await open("healthy-install")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    runner.on(portalRead(scenario)).fails("error: it broke\n", 1)
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(helpLine(app), "Couldn't read the access code of solo-io.")
    mock.timers.tick(2999)
    assert.equal(helpLine(app), "Couldn't read the access code of solo-io.")
    mock.timers.tick(1)
    assert.match(helpLine(app), /^↑↓ field · /)
  })

  test("reads it again on the next x", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    runner.on(portalRead(scenario)).fails("error: it broke\n", 1)
    press(app, "down", "tab", "x")
    await flush()
    runner.on(portalRead(scenario)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    app.press("x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    assert.deepEqual(reads(runner), [portalRead(scenario), portalRead(scenario)])
  })
})

describe("what x reads", () => {
  test("never reaches the store or the stream", async () => {
    const { app, runner, scenario, store } = await open("healthy-install")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    runner.on(portalRead(scenario)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    const id = "TrainingPortal/solo-io"
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream(), store.health()])
    assert.ok(!held.includes(ACCESS_CODE), "the store holds the access code")
    // The stream pane, below the explorer, shows its entries.
    const stream = app.screen().slice(-12).join("\n")
    assert.ok(!stream.includes(ACCESS_CODE), "the stream shows the access code")
  })

  test("leaves the inline admin and robot credentials masked, on the Status and in the YAML", async () => {
    const { app, runner, scenario } = await open("healthy-install", WHOLE)
    scenario.print("watch.trainingportals", {
      type: "MODIFIED",
      object: withEverySecret(ACCESS_CODE, ADMIN, ROBOT, CLIENT),
    })
    runner.on(portalRead(scenario)).returns(JSON.stringify(withEverySecret(ACCESS_CODE, ADMIN, ROBOT, CLIENT)))
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    press(app, "4", "x", "x")
    await flush()
    const masked = withEverySecret(MASK, MASK, MASK, MASK)
    const portal = masked.spec?.portal as Record<string, unknown>
    assert.deepEqual(load(tabRows(app).join("\n")), { ...masked, spec: { ...masked.spec, portal: { ...portal, password: ACCESS_CODE } } })
    const screen = app.screen().join("\n")
    for (const secret of [ADMIN, ROBOT, CLIENT]) {
      assert.ok(!screen.includes(secret), `the screen shows ${secret}`)
    }
  })
})

describe("a context switch", () => {
  /**
   * Runs the whole app on kind-educates, which plays healthy-install, with solo-01, which plays
   * throwaway-environments, in its kubeconfig, and the hand-made portal on both.
   */
  async function openTwo() {
    const runner = createFakeRunner()
    const old = playScenario(runner, "healthy-install")
    const next = playScenario(runner, "throwaway-environments", "solo-01")
    const store = createStore(old.context)
    const sources = startSources({ runner, context: old.context, store })
    let app: TestApp | undefined
    let settling = true
    const viewer = createViewer({
      runner,
      context: old.context,
      store,
      sources,
      platform: "darwin",
      quit: () => {},
      redraw: () => {
        app?.frame.redraw()
        if (settling) {
          app?.settle()
        }
      },
    })
    app = createTestApp({ ...viewer, columns: 140, rows: 40 })
    await flush()
    old.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    /**
     * Switches to solo-01 with the picker from the tree, which has the focus after it, its changes
     * drawn on the next read, as runApp draws them.
     */
    const switchToSolo = async () => {
      if (app.focused() !== "tree/content") {
        app.press("shift+tab")
      }
      app.press("c")
      await flush()
      app.press("down")
      settling = false
      app.press("enter")
      settling = true
      await flush()
      next.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    }
    return { app, runner, old, next, switchToSolo }
  }

  test("masks the access code: the new context's portal shows the mask", async () => {
    const { app, runner, old, switchToSolo } = await openTwo()
    runner.on(portalRead(old)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    await switchToSolo()
    press(app, "down", "tab")
    assert.match(app.screen()[0] ?? "", /^ context solo-01\b/)
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
    assert.ok(!app.screen().join("\n").includes(ACCESS_CODE))
  })

  test("stops a read in flight, which then shows nothing and says nothing", async () => {
    const { app, runner, old, switchToSolo } = await openTwo()
    runner.on(portalRead(old)).cue()
    press(app, "down", "tab", "x")
    await flush()
    await switchToSolo()
    assert.ok(runner.stopped.includes(portalRead(old)), "the switch stops the read")
    press(app, "down", "tab")
    assert.equal(accessCodeRow(app), `Access code ${MASK} x reveals it`)
    assert.ok(!helpLine(app).includes("Couldn't"), helpLine(app))
  })

  test("reads the new context's portal", async () => {
    const { app, runner, next, switchToSolo } = await openTwo()
    await switchToSolo()
    runner.on(portalRead(next)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    press(app, "down", "tab", "x")
    await flush()
    assert.equal(accessCodeRow(app), `Access code ${ACCESS_CODE}`)
    assert.deepEqual(reads(runner), [portalRead(next)])
  })
})

describe("x in a portal's YAML", () => {
  test("shows the access code in its spec, read at that moment, the annotations still masked, and x again masks it", async () => {
    const { app, runner, scenario } = await open("healthy-install", WHOLE)
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    runner.on(portalRead(scenario)).returns(JSON.stringify(withAccessCode(ACCESS_CODE)))
    press(app, "down", "4", "tab", "x")
    await flush()
    const masked = withAccessCode(MASK)
    const revealed = { ...masked, spec: withAccessCode(ACCESS_CODE).spec }
    assert.deepEqual(load(tabRows(app).join("\n")), revealed)
    assert.deepEqual(reads(runner), [portalRead(scenario)])
    app.press("x")
    assert.deepEqual(load(tabRows(app).join("\n")), masked)
  })
})
