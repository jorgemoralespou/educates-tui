import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type Scenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

const GET_CONTEXTS = "kubectl config get-contexts -o name"

/** The kubectl config commands that only read the kubeconfig: the app runs no other. */
const CONFIG_READS = [GET_CONTEXTS, "kubectl config current-context"]

/**
 * Runs the whole app on kind-educates, which plays `healthy-install`, up to the end of the first
 * lists. Its kubeconfig, as recorded, also has solo-01, which plays `throwaway-environments`.
 * `script` scripts more command lines on both before the app starts.
 */
async function open(
  size = { columns: 200, rows: 40 },
  script: (runner: FakeRunner, old: Scenario, next: Scenario) => void = () => {},
) {
  const runner = createFakeRunner()
  const old = playScenario(runner, "healthy-install")
  const next = playScenario(runner, "throwaway-environments", "solo-01")
  script(runner, old, next)
  const store = createStore(old.context)
  // As the entry point does: the sources start first, and the viewer moves them on a switch.
  const sources = startSources({ runner, context: old.context, store })
  let app: TestApp | undefined
  /** Whether a store change draws a frame at once, as a key pressed after it needs. */
  let settling = true
  const viewer = createViewer({
    runner,
    context: old.context,
    store,
    sources,
    platform: "darwin",
    quit: () => {},
    // runApp paints a redraw on the next turn, before the next key; the test app paints on a read.
    redraw: () => {
      app?.frame.redraw()
      if (settling) {
        app?.settle()
      }
    },
  })
  app = createTestApp({ ...viewer, ...size })
  await flush()
  /**
   * Presses `key` with the store's changes drawn only on the next read, as runApp draws them on
   * the next turn: no frame drawn halfway through the key's work can stop or start a watch.
   */
  const pressQuietly = (key: string) => {
    settling = false
    app.press(key)
    settling = true
  }
  return { app, runner, old, next, store, pressQuietly }
}

/** Where the picker's rows are: its first row, and its columns inside its border. */
function pickerRect(app: TestApp) {
  const title = app.find("Contexts")
  if (!title) {
    return null
  }
  const top = app.screen()[title.y] ?? ""
  const left = top.lastIndexOf("╭", title.x)
  const right = top.indexOf("╮", title.x)
  let bottom = title.y + 1
  while (!(app.screen()[bottom] ?? "").slice(left).startsWith("╰")) {
    bottom++
  }
  return { x: left + 1, y: title.y + 1, columns: right - left - 1, rows: bottom - title.y - 1 }
}

/** The picker's rows inside its border, each run of spaces made one, or null while it is closed. */
function picker(app: TestApp) {
  const rect = pickerRect(app)
  if (!rect) {
    return null
  }
  return app
    .screen()
    .slice(rect.y, rect.y + rect.rows)
    .map((line) => line.slice(rect.x, rect.x + rect.columns).replace(/\s+/g, " ").trim())
}

/** The picker's row the highlight is on, as `picker` gives it, or null. */
function highlightedContext(app: TestApp) {
  const rect = pickerRect(app)
  const rows = picker(app) ?? []
  for (let row = 0; rect && row < rect.rows; row++) {
    if (app.cell(rect.x + 1, rect.y + row).inverse) {
      return rows[row] ?? null
    }
  }
  return null
}

/** Presses each key in turn. */
function press(app: TestApp, ...keys: string[]) {
  for (const key of keys) {
    app.press(key)
  }
}

/** The command lines running, sorted. */
function running(runner: FakeRunner) {
  return runner
    .running()
    .map((handle) => [handle.command, ...handle.args].join(" "))
    .sort()
}

/** Opens the picker and switches to solo-01, the context after the one in view. */
async function switchToSolo({ app, pressQuietly }: { app: TestApp; pressQuietly: (key: string) => void }) {
  app.press("c")
  await flush()
  app.press("down")
  pressQuietly("enter")
  await flush()
}

/** The explorer's rows, inside its border, which ends at the corner on its top row. */
function tree(app: TestApp) {
  const screen = app.screen()
  const border = (screen[1] ?? "").indexOf("╮")
  return screen.slice(2).map((line) => line.slice(1, border).trimEnd())
}

/** The tree row the highlight is on, trimmed, or null. */
function highlightedRow(app: TestApp) {
  const rows = tree(app)
  for (let row = 0; row < rows.length; row++) {
    if (app.cell(1, row + 2).inverse) {
      return rows[row]?.trim() ?? ""
    }
  }
  return null
}

/** The stream pane's entries, without their times, inside its border. */
function stream(app: TestApp) {
  const screen = app.screen()
  const top = app.find("Activity")?.y
  assert.ok(top !== undefined, "the stream pane is drawn")
  const bottom = screen.findIndex((line, row) => row > top && line.startsWith("╰"))
  return screen
    .slice(top + 1, bottom)
    .map((line) => line.slice(1).replace(/[│┃]?\s*$/, "").replace(/^ \d\d:\d\d:\d\d {2}/, "").trim())
    .filter((line) => line !== "")
}

/** A recorded list of `throwaway-environments`, as kubectl printed it before the watches started. */
function recordedList(resource: string) {
  return readFileSync(
    new URL(`../../test/fixtures/throwaway-environments/list-before.${resource}.out`, import.meta.url),
    "utf8",
  )
}

describe("the context picker", () => {
  test("c lists the kubeconfig's contexts in a dialog, marking the one in view, its highlight moving with the arrows only", async () => {
    const { app, runner } = await open()
    assert.equal(picker(app), null)

    app.press("c")
    await flush()
    assert.deepEqual(
      runner.started.filter((line) => line.includes(" config ")),
      [GET_CONTEXTS],
    )
    assert.deepEqual(picker(app), ["kind-educates ✓", "solo-01"])
    assert.equal(highlightedContext(app), "kind-educates ✓")
    app.press("down")
    assert.equal(highlightedContext(app), "solo-01")
    app.press("up")
    assert.equal(highlightedContext(app), "kind-educates ✓")
    app.press("j")
    assert.equal(highlightedContext(app), "kind-educates ✓", "j doesn't move the highlight")
    app.press("down")
    app.press("k")
    assert.equal(highlightedContext(app), "solo-01", "k doesn't move it")
  })

  test("names only its own keys and quit in the help line, in short", async () => {
    const { app } = await open({ columns: 100, rows: 30 })
    app.press("c")
    await flush()
    assert.equal(app.screen().at(-1)?.trim(), "↑↓ move · enter switch to it · escape close · q quit")
  })

  test("says it is reading the contexts until kubectl lists them, and why when it can't", async () => {
    const { app, runner } = await open()
    const listing = runner.on(GET_CONTEXTS).cue()
    app.press("c")
    assert.deepEqual(picker(app), ["Reading the kubeconfig's contexts…"])

    const error = 'error: error loading config file "/home/me/.kube/config": yaml: line 3: mapping values are not allowed'
    listing.fail(`${error}\n`, 1)
    await flush()
    assert.equal(picker(app)?.join(" "), `kubectl can't list the contexts (${error}).`)
  })

  test("reads the contexts again each time it opens", async () => {
    const { app, runner } = await open()
    app.press("c")
    await flush()
    app.press("escape")
    runner.on(GET_CONTEXTS).returns("kind-educates\nkind-other\nsolo-01\n")

    app.press("c")
    await flush()
    assert.deepEqual(picker(app), ["kind-educates ✓", "kind-other", "solo-01"])
  })

  test("choosing another context stops every watch, the Pods tab's too, before any starts on it", async () => {
    const opened = await open()
    const { app, runner } = opened
    // The Pods tab of solo-io-w01, the first environment, watches its pods.
    press(app, "down", "down", "3")
    await flush()
    const before = running(runner)
    assert.ok(
      before.includes("kubectl --context kind-educates get pods -n solo-io-w01 --watch --output-watch-events -o json"),
      "the Pods tab watches solo-io-w01's pods",
    )
    const from = runner.log.length

    await switchToSolo(opened)
    const log = runner.log.slice(from).filter((entry) => entry !== `start ${GET_CONTEXTS}`)
    const firstStart = log.findIndex((entry) => entry.startsWith("start "))
    assert.ok(firstStart > 0, "the switch starts watches on solo-01")
    assert.deepEqual(
      log.slice(0, firstStart).sort(),
      before.map((line) => `stop ${line}`),
    )
    assert.deepEqual(
      log.slice(firstStart).filter((entry) => !entry.startsWith("start kubectl --context solo-01 ")),
      [],
      "after the first start on solo-01, only starts on solo-01 follow",
    )
    assert.equal(picker(app), null)
  })

  test("every watch on the new context carries its --context, and no command changes the kubeconfig", async () => {
    const opened = await open()
    const { app, runner, next } = opened
    await switchToSolo(opened)
    next.release()
    assert.ok(running(runner).length > 0)
    assert.deepEqual(
      running(runner).filter((line) => !line.startsWith("kubectl --context solo-01 get ")),
      [],
    )

    // The Pods tab of solo-io-w01, the first environment, whose pods solo-01's recording doesn't hold.
    runner.on(next.line(["get", "pods", "-n", "solo-io-w01", "-o", "json"])).returns('{"kind": "List", "items": []}')
    runner.on(next.line(["get", "pods", "-n", "solo-io-w01", "--watch", "--output-watch-events", "-o", "json"])).hangs()
    press(app, "down", "down", "3")
    await flush()
    const pods = "kubectl --context solo-01 get pods -n solo-io-w01 --watch --output-watch-events -o json"
    assert.ok(running(runner).includes(pods), "the Pods tab watches on solo-01")
    const config = runner.started.filter((line) => line.startsWith("kubectl config "))
    assert.ok(config.length > 0)
    assert.deepEqual(
      config.filter((line) => !CONFIG_READS.includes(line)),
      [],
    )
    assert.ok(!runner.started.some((line) => line.includes("use-context")))
  })

  test("the actions read from the new context too", async () => {
    const opened = await open()
    const { app, runner, next } = opened
    await switchToSolo(opened)
    const secret = next.line(["get", "secret", "training-portal-admin-credentials", "-n", "solo-io-ui", "-o", "json"])
    const fixture = new URL("../../test/fixtures/hand-made/training-portal-admin-credentials.json", import.meta.url)
    runner.on(secret).returns(readFileSync(fixture, "utf8"))
    runner.on("pbcopy").returns("")
    // The admin password, the last field of the solo-io portal's Status.
    press(app, "down", "tab", "end", "y")
    await flush()
    assert.deepEqual(
      runner.started.filter((line) => line.includes(" get secret ")),
      [secret],
    )
  })

  test("stops every command still running on the old context, so a copy of its admin password copies nothing", async () => {
    const opened = await open()
    const { app, runner, old } = opened
    const read = old.line(["get", "secret", "training-portal-admin-credentials", "-n", "solo-io-ui", "-o", "json"])
    const secret = runner.on(read).cue()
    runner.on("pbcopy").returns("")
    // The admin password, the last field of the solo-io portal's Status, read while the switch comes.
    press(app, "down", "tab", "end", "y")
    await flush()
    assert.ok(running(runner).includes(read), "the Secret read is in flight")

    await switchToSolo(opened)
    if (running(runner).includes(read)) {
      const fixture = new URL("../../test/fixtures/hand-made/training-portal-admin-credentials.json", import.meta.url)
      secret.print(readFileSync(fixture, "utf8"))
      secret.end()
    }
    await flush()
    assert.ok(runner.stopped.includes(read), "the switch stops the Secret read")
    assert.deepEqual(runner.stdin, [], "nothing is copied")
    const help = app.screen().at(-1) ?? ""
    assert.ok(!help.includes("admin password"), `the help line says nothing of the old context's copy: ${help}`)
  })

  test("the stream starts over, the tree as it starts, and the new context's summary line follows", async () => {
    const opened = await open()
    const { app, runner, next } = opened
    // Collapse solo-io, then expand the Workshops root and leave the selection on it.
    press(app, "down", "enter", "down", "enter")
    assert.equal(highlightedRow(app), "▾ Workshops")
    assert.deepEqual(stream(app), ["Context kind-educates  1 portal · 11 environments · 0 sessions · 11 workshops"])
    const workshops = runner.on(next.line(["get", "workshops.training.educates.dev", "-o", "json"])).cue()

    await switchToSolo(opened)
    assert.deepEqual(stream(app), [], "nothing of kind-educates is left, and solo-01's workshops aren't listed yet")
    assert.match(app.screen()[0] ?? "", /^ context solo-01\b/)
    workshops.print(recordedList("workshops"))
    workshops.end()
    await flush()
    assert.deepEqual(stream(app), ["Context solo-01  1 portal · 11 environments · 0 sessions · 11 workshops"])
    const rows = tree(app)
    assert.match(rows[0] ?? "", /^▾ Portals$/)
    assert.match(rows[1] ?? "", /^ {2}▾ solo-io {2}11 environments$/)
    assert.match(rows[2] ?? "", /^ {6}solo-io-w01\b/)
    assert.match(rows[13] ?? "", /^▸ Workshops$/)
    assert.equal(highlightedRow(app), "▾ Portals")
  })

  test("w's choice outlasts the switch", async () => {
    const opened = await open()
    const { app } = opened
    const help = () => app.screen().at(-1)?.trim() ?? ""
    press(app, "down", "4", "tab", "w")
    assert.match(help(), /^↑↓←→ scroll · w wrap · /, "the portal's YAML is unwrapped")

    await switchToSolo(opened)
    await flush()
    assert.match(app.screen()[0] ?? "", /^ context solo-01\b/)
    assert.equal(app.focused(), "details-body/viewport", "the details pane keeps the focus")
    press(app, "shift+tab", "down", "4", "tab")
    assert.match(help(), /^↑↓←→ scroll · w wrap · /, "solo-01's portal's YAML is unwrapped too")
  })

  test("the stream's filter and follow start over too", async () => {
    const opened = await open()
    const { app } = opened
    press(app, "f", "/")
    app.type("Context")
    app.press("enter")
    /** The stream pane's title, from its top border. */
    const title = () => {
      const top = app.find("Activity")
      assert.ok(top)
      return (app.screen()[top.y] ?? "").slice(top.x).replace(/\s*─*╮?$/, "")
    }
    assert.equal(title(), 'Activity · filter "Context" · following Portals')
    await switchToSolo(opened)
    assert.equal(title(), "Activity")
  })

  test("the Events tab lists the new context's Warning Events, and none of the old one's", async () => {
    const warnings = ["get", "events", "--all-namespaces", "--field-selector", "type=Warning", "-o", "json"]
    /** A Warning Event about a pod in the environment solo-io-w01, which both contexts have. */
    const event = (name: string, reason: string) => ({
      apiVersion: "v1",
      kind: "Event",
      metadata: { name, namespace: "solo-io-w01", resourceVersion: `${name}-1` },
      involvedObject: { apiVersion: "v1", kind: "Pod", name: "registry-5c8d", namespace: "solo-io-w01" },
      type: "Warning",
      reason,
      message: `${reason} on ${name}`,
      count: 1,
      eventTime: null,
      lastTimestamp: "2026-12-19T16:50:00Z",
    })
    const listOf = (...items: unknown[]) => `${JSON.stringify({ kind: "List", items })}\n`
    const opened = await open({ columns: 200, rows: 40 }, (runner, old, next) => {
      runner.on(old.line(warnings)).returns(listOf(event("kind-educates.1", "BackOff")))
      runner.on(next.line(warnings)).returns(listOf(event("solo-01.1", "FailedMount")))
    })
    const { app } = opened
    // The tab's rows, which name the pod as kubectl does; the stream names it "Pod registry-5c8d".
    const reasons = () => app.screen().filter((line) => line.includes("pod/registry-5c8d"))
    press(app, "down", "down", "2")
    assert.equal(reasons().length, 1)
    assert.match(reasons()[0] ?? "", /BackOff on kind-educates\.1/)

    await switchToSolo(opened)
    press(app, "down", "down", "2")
    assert.equal(reasons().length, 1)
    assert.match(reasons()[0] ?? "", /FailedMount on solo-01\.1/)
  })

  test("choosing the context in view only closes the picker", async () => {
    const { app, runner } = await open()
    const from = runner.log.length
    app.press("c")
    await flush()
    app.press("enter")
    assert.equal(picker(app), null)
    assert.deepEqual(runner.log.slice(from), [`start ${GET_CONTEXTS}`])
  })

  test("a click on a context switches to it", async () => {
    const { app } = await open()
    app.press("c")
    await flush()
    const solo = app.find("solo-01")
    assert.ok(solo, "the picker lists solo-01")
    app.click(solo.x, solo.y)
    await flush()
    assert.equal(picker(app), null)
    assert.match(app.screen()[0] ?? "", /^ context solo-01\b/)
  })

  test("Esc closes it, and the watches carry on", async () => {
    const { app, runner } = await open()
    const running = runner.running().length
    app.press("c")
    await flush()
    assert.ok(picker(app), "the picker is open")

    app.press("escape")
    assert.equal(picker(app), null)
    assert.deepEqual(runner.stopped, [])
    assert.equal(runner.running().length, running)
  })
})
