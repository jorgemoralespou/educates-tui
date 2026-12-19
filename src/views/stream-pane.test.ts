import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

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
