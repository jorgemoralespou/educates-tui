import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, recordedFailure, type Scenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** The destructive role's palette colour in the default theme: a failing watch's. */
const RED = 1

/**
 * Runs the whole app on a recorded scenario and a mocked clock, up to the end of the first
 * lists. `script` changes the scenario's commands before the sources start.
 */
async function open(name: string, script: (runner: FakeRunner, scenario: Scenario) => void = () => {}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  script(runner, scenario)
  const store = createStore()
  let app: TestApp | undefined
  let quits = 0
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    quit: () => quits++,
    redraw: () => {
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, columns: 100, rows: 30 })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, quits: () => quits }
}

/** Moves the mocked clock on by `ms`, then lets the processes it started answer. */
async function tick(ms: number) {
  mock.timers.tick(ms)
  await flush()
}

function strip(app: TestApp) {
  return app.screen()[0] ?? ""
}

describe("the strip", () => {
  afterEach(() => mock.timers.reset())

  test("is marked while a watch is retrying, in a failing watch's colour, until it recovers", async () => {
    const { app, scenario } = await open("healthy-install")
    assert.doesNotMatch(strip(app), /retrying/)

    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue("watch.trainingportals").fail(lost.stderr, lost.code)
    await flush()
    assert.match(strip(app), /\b1 watch retrying$/)
    const mark = app.find("1 watch retrying")
    assert.ok(mark)
    assert.equal(app.cell(mark.x, mark.y).fg, RED)

    await tick(500)
    scenario.cue("watch.workshopsessions").fail(lost.stderr, lost.code)
    await flush()
    assert.match(strip(app), /\b2 watches retrying$/)

    await tick(500)
    assert.match(strip(app), /\b1 watch retrying$/)
    await tick(500)
    assert.doesNotMatch(strip(app), /retrying/)
    assert.match(strip(app), /\bkind-educates\b/)
  })
})
