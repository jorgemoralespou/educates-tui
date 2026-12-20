import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type Scenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

const SIZE = { columns: 140, rows: 30 }

/** Runs the whole app on a recorded scenario on `platform`, up to the end of the first lists. */
async function open(name: string, platform: string, size = SIZE) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore()
  let app: TestApp | undefined
  let redraws = 0
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    platform,
    quit: () => {},
    // runApp paints a redraw on the next turn, before the next key; the test app paints on a read.
    redraw: () => {
      redraws++
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, store, redraws: () => redraws }
}

/** Presses each key in turn. */
function press(app: TestApp, ...keys: string[]) {
  for (const key of keys) {
    app.press(key)
  }
}

/** The help line, the screen's last row. */
function helpLine(app: TestApp) {
  const screen = app.screen()
  return (screen[screen.length - 1] ?? "").trim()
}

describe("y copies", () => {
  afterEach(() => mock.timers.reset())

  test("the selected node's name while the tree has the focus, with pbcopy on macOS", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "solo-io" }])
    assert.equal(helpLine(app), "Copied solo-io.")
  })

  test("with wl-copy on Linux when it is on the PATH", async () => {
    const { app, runner } = await open("healthy-install", "linux")
    runner.on("wl-copy").returns("")
    press(app, "down", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "wl-copy", text: "solo-io" }])
    assert.equal(helpLine(app), "Copied solo-io.")
  })

  test("with xclip on Linux when wl-copy isn't on the PATH", async () => {
    const { app, runner } = await open("healthy-install", "linux")
    runner.on("wl-copy").missing()
    runner.on("xclip -selection clipboard").returns("")
    press(app, "down", "y")
    await flush()
    assert.deepEqual(
      runner.stdin.filter((written) => written.line === "xclip -selection clipboard"),
      [{ line: "xclip -selection clipboard", text: "solo-io" }],
    )
    assert.equal(helpLine(app), "Copied solo-io.")
  })

  for (const { platform, commands } of [
    { platform: "darwin", commands: ["pbcopy"] },
    { platform: "linux", commands: ["wl-copy", "xclip -selection clipboard"] },
  ]) {
    test(`nothing on ${platform} without a clipboard command, and says copying is not available`, async () => {
      const { app, runner } = await open("healthy-install", platform)
      for (const command of commands) {
        runner.on(command).missing()
      }
      press(app, "down", "y")
      await flush()
      assert.equal(helpLine(app), "Copying is not available: no clipboard command is on the PATH.")
    })
  }

  test("nothing on another platform, and says copying is not available", async () => {
    const { app, runner } = await open("healthy-install", "win32")
    press(app, "down", "y")
    await flush()
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Copying is not available: no clipboard command is on the PATH.")
  })

  test("and says so when the clipboard command fails", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").fails("pbcopy: it broke\n", 1)
    press(app, "down", "y")
    await flush()
    assert.equal(helpLine(app), "Couldn't copy: pbcopy exited with 1.")
  })

  test("says so in the help line until the next key, which brings the keys back", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "y")
    await flush()
    assert.equal(helpLine(app), "Copied solo-io.")
    press(app, "1")
    assert.match(helpLine(app), /^↑↓ move · enter expand · /)
  })

  test("says so in the help line for 3 seconds, which bring the keys back", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "y")
    await flush()
    assert.equal(helpLine(app), "Copied solo-io.")
    mock.timers.tick(2999)
    assert.equal(helpLine(app), "Copied solo-io.")
    mock.timers.tick(1)
    assert.match(helpLine(app), /^↑↓ move · enter expand · /)
  })

  test("and an open's message after it has 3 seconds of its own", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    runner.on("open https://solo-io-ui.default.educates.test").returns("")
    press(app, "down", "y")
    await flush()
    mock.timers.tick(2000)
    app.press("o")
    await flush()
    assert.equal(helpLine(app), "Opened https://solo-io-ui.default.educates.test.")
    mock.timers.tick(2999)
    assert.equal(helpLine(app), "Opened https://solo-io-ui.default.educates.test.")
    mock.timers.tick(1)
    assert.match(helpLine(app), /^↑↓ move · enter expand · /)
  })

  test("leaves no redraw due once a key has cleared the message", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { app, runner, redraws } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "y")
    await flush()
    app.press("1")
    const drawn = redraws()
    mock.timers.tick(3000)
    assert.equal(redraws(), drawn)
  })

  test("leaves no redraw due once the app has quit, from the full help too", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { app, runner, redraws } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    // The copy is done after the full help has opened, and its message waits behind it.
    press(app, "down", "y", "?")
    await flush()
    app.press("q")
    const drawn = redraws()
    mock.timers.tick(3000)
    assert.equal(redraws(), drawn)
  })

  test("and says so when the clipboard command can't start", async () => {
    const { app } = await open("healthy-install", "darwin")
    // The fake runner throws for a command line it has no script for, as spawn does for arguments it refuses.
    press(app, "down", "y")
    await flush()
    assert.equal(helpLine(app), "Couldn't start the command.")
  })

  test("nothing while a root is selected, and says so", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "y")
    await flush()
    assert.deepEqual(runner.started.filter((line) => line === "pbcopy"), [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("the highlighted field of the Health's Status while the strip has the focus, and from the details pane", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "shift+tab", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "Ready" }])
    assert.equal(helpLine(app), "Copied EducatesClusterConfig.")
    press(app, "down", "y")
    await flush()
    assert.deepEqual(runner.stdin[1], { line: "pbcopy", text: "Managed" })
    assert.equal(helpLine(app), "Copied Mode.")

    // From the strip, Shift+Tab goes round to the stream, then to the details pane.
    press(app, "shift+tab", "shift+tab", "home", "y")
    await flush()
    assert.deepEqual(runner.stdin[2], { line: "pbcopy", text: "Ready" })
    assert.equal(helpLine(app), "Copied EducatesClusterConfig.")
  })

  test("the highlighted field's value while the details pane has the focus", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "tab", "down", "down", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "https://solo-io-ui.default.educates.test" }])
    assert.equal(helpLine(app), "Copied URL.")

    press(app, "down", "down", "y")
    await flush()
    assert.equal(runner.stdin[1]?.text.split("\n")[0], "lab-a01-llm-consumption", "a list is copied a line a name")
    assert.equal(runner.stdin[1]?.text.split("\n").length, 11)
  })

  test("nothing for a field without a value, and says so", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "tab", "down", "y")
    await flush()
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("the selected node's name while the details pane has the focus on its YAML", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "down", "4", "tab", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "solo-io" }])
  })
})

/** The first recorded document of `watch`, made over into a MODIFIED event with `spec` merged in. */
function withSpec(scenario: Scenario, watch: string, spec: Record<string, unknown>): WatchDocument {
  const recorded = scenario.documents.find((document) => document.watch === watch)
  assert.ok(recorded, `the scenario records ${watch}`)
  const { object } = recorded.value
  return {
    type: "MODIFIED",
    object: { ...object, metadata: { ...object.metadata, resourceVersion: "1" }, spec: { ...object.spec, ...spec } },
  }
}

describe("o opens", () => {
  test("the selected portal's URL with open on macOS", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("open https://solo-io-ui.default.educates.test").returns("")
    press(app, "down", "o")
    await flush()
    assert.ok(runner.started.includes("open https://solo-io-ui.default.educates.test"))
    assert.equal(helpLine(app), "Opened https://solo-io-ui.default.educates.test.")
  })

  test("with xdg-open on Linux", async () => {
    const { app, runner } = await open("healthy-install", "linux")
    runner.on("xdg-open https://solo-io-ui.default.educates.test").returns("")
    press(app, "down", "o")
    await flush()
    assert.ok(runner.started.includes("xdg-open https://solo-io-ui.default.educates.test"))
    assert.equal(helpLine(app), "Opened https://solo-io-ui.default.educates.test.")
  })

  test("a session's URL, from the details pane too", async () => {
    const { app, runner, scenario } = await open("session-lifecycle", "darwin")
    runner.on("open https://solo-io-w05-7ctf.default.educates.test").returns("")
    // The session has its URL once its allocation is through.
    const allocations = scenario.documents.filter((document) => document.watch === "watch.workshopallocations")
    scenario.releaseThrough((document) => document === allocations[3])
    press(app, "down", "down", "down", "down", "down", "down", "enter", "down", "tab", "o")
    await flush()
    assert.ok(runner.started.includes("open https://solo-io-w05-7ctf.default.educates.test"))
  })

  test("a workshop's spec.url", async () => {
    const { app, runner, scenario } = await open("healthy-install", "darwin")
    runner.on("open https://educates.dev/workshops/kagent").returns("")
    scenario.print("watch.workshops", withSpec(scenario, "watch.workshops", { url: "https://educates.dev/workshops/kagent" }))
    press(app, "end", "enter", "down", "o")
    await flush()
    assert.ok(runner.started.includes("open https://educates.dev/workshops/kagent"))
  })

  test("nothing on an environment, a root, a workshop without a URL or the strip, and says there is no URL", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    const opened = () => runner.started.filter((line) => line.startsWith("open "))
    for (const keys of [["o"], ["down", "down", "o"], ["end", "enter", "down", "o"], ["shift+tab", "o"]]) {
      press(app, ...keys)
      await flush()
      assert.deepEqual(opened(), [])
      assert.equal(helpLine(app), "There is no URL to open here.")
    }
  })

  test("and says so when the command fails", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("open https://solo-io-ui.default.educates.test").fails("", 1)
    press(app, "down", "o")
    await flush()
    assert.equal(helpLine(app), "Couldn't open https://solo-io-ui.default.educates.test: open exited with 1.")
  })

  test("nothing without an open-URL command, and says opening is not available", async () => {
    for (const platform of ["linux", "win32"]) {
      const { app, runner } = await open("healthy-install", platform)
      runner.on("xdg-open https://solo-io-ui.default.educates.test").missing()
      press(app, "down", "o")
      await flush()
      assert.equal(helpLine(app), "Opening a URL is not available: no open-URL command is on the PATH.", platform)
    }
  })
})

/** The fake password of the hand-made admin credentials Secret, decoded. */
const PASSWORD = "fixture-admin-password" // betterleaks:allow
/** The same password as the Secret holds it. */
const ENCODED = "Zml4dHVyZS1hZG1pbi1wYXNzd29yZA=="

const SECRET = new URL("../../test/fixtures/hand-made/training-portal-admin-credentials.json", import.meta.url)

/** The details pane's rows, with each run of spaces made one. */
function pane(app: TestApp) {
  const top = app.screen()[1] ?? ""
  const x = top.indexOf("╭", 1)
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

/** The command line that reads the admin credentials Secret of the recorded portal solo-io. */
function secretRead(scenario: Scenario) {
  return scenario.line(["get", "secret", "training-portal-admin-credentials", "-n", "solo-io-ui", "-o", "json"])
}

/** Records every screen the steps draw, to check none of them ever shows the password. */
function screens(app: TestApp) {
  const drawn: string[] = []
  return {
    press: (...keys: string[]) => {
      for (const key of keys) {
        app.press(key)
        drawn.push(app.screen().join("\n"))
      }
    },
    flush: async () => {
      await flush()
      drawn.push(app.screen().join("\n"))
    },
    /** Fails when any screen drawn so far holds the password, plain or as the Secret holds it. */
    assertNoPassword: () => {
      assert.ok(drawn.length > 0)
      for (const screen of drawn) {
        assert.ok(!screen.includes(PASSWORD) && !screen.includes(ENCODED), screen)
      }
    },
  }
}

describe("the admin password", () => {
  test("shows masked in a portal's Status, with the key that copies it", async () => {
    const { app } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
    press(app, "down")
    assert.ok(pane(app).includes("Admin password •••••••• y copies it"), pane(app).join("\n"))
  })
})

describe("y on the admin password", () => {
  test("reads the portal's admin Secret once, writes its password to pbcopy's stdin and never draws it", async () => {
    const { app, runner, scenario } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
    runner.on(secretRead(scenario)).returns(readFileSync(SECRET, "utf8"))
    runner.on("pbcopy").returns("")
    const steps = screens(app)
    steps.press("down", "tab", "end", "y")
    await steps.flush()
    assert.deepEqual(
      runner.started.filter((line) => / get secrets?( |$)/.test(line)),
      [secretRead(scenario)],
    )
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: PASSWORD }])
    assert.equal(helpLine(app), "Copied the admin password of solo-io.")
    steps.assertNoPassword()
  })

  for (const { name, script } of [
    {
      name: "kubectl fails, even with the password in its stderr",
      script: (runner: FakeRunner, line: string) =>
        runner.on(line).fails(`error: it broke near "password": "${ENCODED}" (${PASSWORD})\n`, 1),
    },
    {
      name: "kubectl prints a Secret cut short",
      script: (runner: FakeRunner, line: string) => runner.on(line).returns(readFileSync(SECRET, "utf8").slice(0, 120)),
    },
    {
      name: "kubectl prints something other than a Secret",
      script: (runner: FakeRunner, line: string) => runner.on(line).returns(`password: ${PASSWORD}\n`),
    },
    {
      name: "the Secret has no password",
      script: (runner: FakeRunner, line: string) =>
        runner.on(line).returns(JSON.stringify({ kind: "Secret", data: { username: "ZWR1Y2F0ZXM=" } })),
    },
  ]) {
    test(`says only that it couldn't read the password when ${name}`, async () => {
      const { app, runner, scenario } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
      script(runner, secretRead(scenario))
      runner.on("pbcopy").returns("")
      const steps = screens(app)
      steps.press("down", "tab", "end", "y")
      await steps.flush()
      assert.equal(helpLine(app), "Couldn't read the admin password of solo-io.")
      assert.deepEqual(runner.stdin, [], "nothing is copied")
      steps.assertNoPassword()
    })
  }

  test("says only how the clipboard command failed when it does", async () => {
    const { app, runner, scenario } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
    runner.on(secretRead(scenario)).returns(readFileSync(SECRET, "utf8"))
    runner.on("pbcopy").fails(`pbcopy: can't take ${PASSWORD}\n`, 1)
    const steps = screens(app)
    steps.press("down", "tab", "end", "y")
    await steps.flush()
    assert.equal(helpLine(app), "Couldn't copy: pbcopy exited with 1.")
    steps.assertNoPassword()
  })

  test("says copying is not available without a clipboard command", async () => {
    const { app, runner, scenario } = await open("healthy-install", "linux", { columns: 140, rows: 40 })
    runner.on(secretRead(scenario)).returns(readFileSync(SECRET, "utf8"))
    runner.on("wl-copy").missing()
    runner.on("xclip -selection clipboard").missing()
    const steps = screens(app)
    steps.press("down", "tab", "end", "y")
    await steps.flush()
    assert.equal(helpLine(app), "Copying is not available: no clipboard command is on the PATH.")
    steps.assertNoPassword()
  })

  test("never reaches the store", async () => {
    const { app, runner, scenario, store } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
    runner.on(secretRead(scenario)).returns(readFileSync(SECRET, "utf8"))
    runner.on("pbcopy").returns("")
    press(app, "down", "tab", "end", "y")
    await flush()
    assert.equal(runner.stdin[0]?.text, PASSWORD)
    const held = JSON.stringify([
      store.tree(),
      store.health(),
      store.watches(),
      store.details("TrainingPortal/solo-io"),
      store.object("TrainingPortal/solo-io"),
    ])
    assert.ok(!held.includes(PASSWORD) && !held.includes(ENCODED))
  })

  test("reads no Secret and copies nothing for a portal that names no admin Secret yet", async () => {
    const { app, runner, scenario } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
    runner.on("pbcopy").returns("")
    const portal = scenario.documents.find((document) => document.watch === "watch.trainingportals")
    assert.ok(portal)
    const { object } = portal.value
    scenario.print("watch.trainingportals", {
      type: "MODIFIED",
      object: {
        ...object,
        metadata: { ...object.metadata, resourceVersion: "1" },
        status: { educates: { ...object.status?.educates, credentialSecrets: undefined } },
      },
    })
    press(app, "down")
    assert.ok(pane(app).includes("Admin password –"), pane(app).join("\n"))
    press(app, "tab", "end", "y")
    await flush()
    assert.ok(!runner.started.some((line) => / get secrets?( |$)/.test(line)))
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("never asks for the robot credentials Secret, nor lists Secrets", async () => {
    const { app, runner, scenario } = await open("healthy-install", "darwin", { columns: 140, rows: 40 })
    runner.on(secretRead(scenario)).returns(readFileSync(SECRET, "utf8"))
    runner.on("pbcopy").returns("")
    runner.on("open https://solo-io-ui.default.educates.test").returns("")
    press(app, "down", "y", "o", "tab", "y", "end", "y", "4", "y", "1", "y")
    await flush()
    assert.ok(!runner.started.some((line) => line.includes("robot")))
    assert.deepEqual(
      [...new Set(runner.started.filter((line) => / get secrets?( |$)/.test(line)))],
      [secretRead(scenario)],
    )
  })
})
