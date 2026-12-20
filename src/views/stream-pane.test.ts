import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** The palette colours of the default theme's destructive, success and warning roles. */
const RED = 1
const GREEN = 2
const YELLOW = 3

/** 16:56:25 on the day the session was recorded, in the local time zone the stream shows. */
const RECORDED = new Date(2026, 11, 19, 16, 56, 25).getTime()

/**
 * Runs the whole app on a recorded scenario and a mocked clock, up to the end of the first
 * lists.
 */
async function open(name: string, size = { columns: 120, rows: 30 }) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: RECORDED })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore(scenario.context)
  let app: TestApp | undefined
  /** Whether a store change draws a frame at once, as a key pressed after it needs. */
  let settling = true
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    platform: "darwin",
    quit: () => {},
    redraw: () => {
      app?.frame.redraw()
      if (settling) {
        app?.settle()
      }
    },
  })
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  /** Runs `changes` with a frame drawn only when the screen is next read: for thousands of entries. */
  const quietly = (changes: () => void) => {
    settling = false
    changes()
    settling = true
  }
  return { app, runner, scenario, store, quietly }
}

/** The stream pane's rows, inside its border and without its scroll bar. */
function stream(app: TestApp) {
  const screen = app.screen()
  const top = app.find("Activity")?.y
  assert.ok(top !== undefined, "the stream pane is drawn")
  const bottom = screen.findIndex((line, row) => row > top && line.startsWith("╰"))
  return screen.slice(top + 1, bottom).map((line) =>
    line
      .slice(1)
      .replace(/│$/, "")
      .replace(/┃?\s*$/, "")
      .trim(),
  )
}

describe("the stream pane", () => {
  afterEach(() => mock.timers.reset())

  test("fills from a replayed scenario and keeps the newest entry in view", async () => {
    const { app, scenario } = await open("session-lifecycle")
    assert.deepEqual(stream(app), [
      "16:56:25  Context kind-educates  1 portal · 11 environments · 0 sessions · 11 workshops",
      "",
      "",
      "",
      "",
      "",
      "",
    ])

    mock.timers.tick(3000)
    scenario.release()
    assert.deepEqual(stream(app), [
      "16:56:28  WorkshopSession solo-io-w05-7ctf  phase – → Allocating",
      "16:56:28  WorkshopSession solo-io-w05-7ctf  phase Allocating → Allocated",
      "16:56:28  WorkshopAllocation solo-io-w05-7ctf  created",
      "16:56:28  WorkshopAllocation solo-io-w05-7ctf  phase – → Pending",
      "16:56:28  WorkshopAllocation solo-io-w05-7ctf  phase Pending → Allocated",
      "16:56:28  WorkshopSession solo-io-w05-7ctf  deleted",
      "16:56:28  WorkshopAllocation solo-io-w05-7ctf  deleted",
    ])
  })

  test("draws each entry in its phase group's colour, after its time in the muted style", async () => {
    const { app, scenario } = await open("session-lifecycle", { columns: 120, rows: 40 })
    scenario.release()
    /** The colour of the cell `offset` columns into the first row that shows `text`, or "dim" when it's muted. */
    const colour = (text: string, offset: number) => {
      const at = app.find(text)
      assert.ok(at, `the stream shows "${text}"`)
      const cell = app.cell(at.x + offset, at.y)
      return cell.dim ? "dim" : cell.fg
    }
    const plain = app.cell(0, app.screen().length - 1).fg
    assert.equal(colour("16:56:25  Context", 0), "dim", "the time is muted")
    assert.equal(colour("16:56:25  Context", 10), plain, "the summary line has no phase")
    assert.equal(colour("solo-io-w05-7ctf  created", 0), "dim", "a session with no phase yet is unknown")
    assert.equal(colour("solo-io-w05-7ctf  phase – → Allocating", 0), YELLOW)
    assert.equal(colour("solo-io-w05-7ctf  phase Allocating → Allocated", 0), GREEN)
    assert.equal(colour("solo-io-w05-7ctf  phase Pending → Allocated", 0), GREEN)
    assert.equal(colour("solo-io-w05-7ctf  deleted", 0), plain, "what was deleted has no phase")
    assert.equal(colour("solo-io-w05-7ctf  phase – → Allocating", 25), YELLOW, "the text is drawn in the colour too")
  })

  test("draws an installer entry in its condition's colour", async () => {
    const { app, runner } = await open("healthy-install", { columns: 160, rows: 30 })
    playScenario(runner, "installer-condition-flip").release()
    const at = (text: string) => {
      const found = app.find(text)
      assert.ok(found, `the stream shows "${text}"`)
      return app.cell(found.x, found.y).fg
    }
    assert.equal(at("LookupService cluster  phase Ready → Installing"), RED)
    assert.equal(at("LookupService cluster  condition Ready True → False"), RED)
    assert.equal(at("LookupService cluster  phase Installing → Ready"), GREEN)
    assert.equal(at("LookupService cluster  condition Ready False → True"), GREEN)
  })

  test("stays where it is scrolled back to while entries arrive, and follows the newest again from the end", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.release()
    const session = scenario.documents.find((document) => document.watch === "watch.workshopsessions")?.value
    assert.ok(session)
    /** Prints a session with no phase yet, which the stream reports as created. */
    const create = (name: string) =>
      scenario.print("watch.workshopsessions", {
        type: "ADDED",
        object: { ...session.object, metadata: { ...session.object.metadata, name } },
      })
    const last = () => stream(app).at(-1)
    assert.equal(last(), "16:56:25  WorkshopAllocation solo-io-w05-7ctf  deleted")

    app.press("tab")
    app.press("tab")
    app.press("up")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted")
    create("solo-io-w05-new1")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted", "the view stays put")

    app.press("end")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-new1  created")
    create("solo-io-w05-new2")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-new2  created", "the newest is in view again")

    // The wheel scrolls back too, and the arrows scroll, while `j` and `k` don't.
    const top = app.find("Activity")
    assert.ok(top)
    app.wheel(10, top.y + 2, "up")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted")
    app.press("down")
    assert.equal(last(), "16:56:25  WorkshopAllocation solo-io-w05-7ctf  deleted")
    app.press("up")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted")
    app.press("j")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted", "j doesn't scroll")
    app.press("k")
    assert.equal(last(), "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted", "k doesn't scroll")
  })

  test("keeps the entries in view while scrolled back as the oldest are dropped", async () => {
    const { app, scenario, store, quietly } = await open("session-lifecycle")
    const session = scenario.documents.find((document) => document.watch === "watch.workshopsessions")?.value
    assert.ok(session)
    const create = (count: number, from: number) => {
      for (let at = from; at < from + count; at++) {
        const name = `solo-io-w05-${String(at).padStart(5, "0")}`
        scenario.print("watch.workshopsessions", {
          type: "ADDED",
          object: { ...session.object, metadata: { ...session.object.metadata, name } },
        })
      }
    }
    // The summary line and 28 more entries, scrolled back three rows from the end.
    create(28, 0)
    app.press("tab")
    app.press("tab")
    app.press("up")
    app.press("up")
    app.press("up")
    const shown = stream(app)
    assert.equal(shown.at(-1), "16:56:25  WorkshopSession solo-io-w05-00024  created")

    // 10,004 entries in all: the oldest four are dropped.
    quietly(() => create(9975, 28))
    assert.equal(store.stream()[0]?.seq, 4)
    assert.deepEqual(stream(app), shown)
  })

  test("a hides the pane, giving its rows to the explorer, and shows it again", async () => {
    const { app } = await open("healthy-install")
    const shown = app.find("Activity")
    assert.ok(shown)
    app.press("a")
    assert.equal(app.find("Activity"), null)
    assert.equal(app.find("Explorer")?.y, 1)
    assert.match(app.screen()[28] ?? "", /^╰/, "the explorer reaches the help line")
    app.press("a")
    assert.deepEqual(app.find("Activity"), shown)
  })

  test("a gives the focus to the tree when the hidden pane had it", async () => {
    const { app } = await open("healthy-install")
    app.press("tab")
    app.press("tab")
    assert.equal(app.focused(), "stream/viewport")
    app.press("a")
    assert.equal(app.focused(), "tree/content")
    assert.match(app.screen()[29] ?? "", /^ up move up · down move down · /)
  })

  test("m maximizes the pane over the explorer with the focus, and restores it", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.release()
    const shown = app.find("Activity")
    app.press("m")
    assert.equal(app.find("Explorer"), null)
    assert.equal(app.find("Activity")?.y, 1)
    assert.equal(app.focused(), "stream/viewport")
    assert.match(app.screen()[29] ?? "", /^ up scroll up · down scroll down · /, "the help line names the stream's keys")
    assert.equal(stream(app).length, 26)
    assert.deepEqual(stream(app).slice(0, 2), [
      "16:56:25  Context kind-educates  1 portal · 11 environments · 0 sessions · 11 workshops",
      "16:56:25  WorkshopSession solo-io-w05-7ctf  created",
    ])

    app.press("m")
    assert.equal(app.find("Explorer")?.y, 1)
    assert.deepEqual(app.find("Activity"), shown)
    assert.equal(app.focused(), "stream/viewport", "the stream keeps the focus")
  })

  test("m maximizes a hidden pane, and a hides a maximized one", async () => {
    const { app } = await open("healthy-install")
    app.press("a")
    app.press("m")
    assert.equal(app.find("Activity")?.y, 1)
    app.press("a")
    assert.equal(app.find("Activity"), null)
    assert.equal(app.find("Explorer")?.y, 1)
  })

  test("m stops the Pods tab's watch while the explorer is out of view, and restoring starts it again", async () => {
    const { app, runner } = await open("healthy-install")
    const watch = "kubectl --context kind-educates get pods -n solo-io-ui --watch --output-watch-events -o json"
    runner.on("kubectl --context kind-educates get pods -n solo-io-ui -o json").returns('{"items": []}\n')
    runner.on(watch).hangs()
    app.press("down")
    app.press("3")
    await flush()
    const running = () => runner.running().filter((handle) => [handle.command, ...handle.args].join(" ") === watch)
    assert.equal(running().length, 1)
    app.press("m")
    assert.equal(running().length, 0)
    app.press("m")
    await flush()
    assert.equal(running().length, 1)
  })

  test("y copies the selected node's name while maximized, not a field of the details pane out of view", async () => {
    const { app, runner } = await open("healthy-install")
    runner.on("pbcopy").returns("")
    app.press("down")
    app.press("tab")
    app.press("down")
    app.press("down")
    app.press("m")
    assert.equal(app.focused(), "stream/viewport")
    app.press("y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "solo-io" }])
  })

  test("joins the Tab cycle after the details pane, before it goes round to the strip", async () => {
    const { app } = await open("healthy-install")
    assert.equal(app.focused(), "tree/content")
    app.press("tab")
    assert.equal(app.focused(), "details-body/viewport")
    app.press("tab")
    assert.equal(app.focused(), "stream/viewport")
    app.press("tab")
    assert.equal(app.focused(), "strip/content")
    app.press("shift+tab")
    assert.equal(app.focused(), "stream/viewport")
  })
})
