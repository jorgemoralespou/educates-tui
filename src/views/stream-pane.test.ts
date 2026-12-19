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
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    quit: () => {},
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
