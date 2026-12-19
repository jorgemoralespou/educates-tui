import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, notInstalled, playScenario, recordedFailure, type Scenario } from "../runner/scenario.ts"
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

/** The Educates resources the app watches, none of which a cluster without Educates has. */
const RESOURCES = [
  "trainingportals.training.educates.dev",
  "workshopenvironments.training.educates.dev",
  "workshopsessions.training.educates.dev",
  "educatesclusterconfigs.config.educates.dev",
]

/** Scripts every Educates list to fail as kubectl does on a server without the resource type. */
function withoutEducates(runner: FakeRunner, scenario: Scenario) {
  for (const resource of RESOURCES) {
    const missing = notInstalled(resource)
    runner.on(scenario.line(["get", resource, "-o", "json"])).fails(missing.stderr, missing.code)
  }
}

/** The explorer's text, inside its border. */
function explorer(app: TestApp) {
  const screen = app.screen()
  const top = app.find("Explorer")?.y ?? 1
  const bottom = app.find("Activity")?.y ?? screen.length
  return screen
    .slice(top + 1, bottom - 1)
    .map((line) => line.replace(/^│/, "").replace(/\s*│$/, "").trim())
    .filter((line) => line !== "")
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

  test("and the explorer say when the context has no Educates 4 install, and the app stays up", async () => {
    const { app, quits } = await open("no-educates-install", withoutEducates)
    assert.match(strip(app), /^ context kind-educates · no Educates 4 install$/)
    assert.deepEqual(explorer(app), [
      "This context has no Educates 4 install.",
      "The app looks for one every 30 seconds.",
    ])

    app.press("?")
    assert.ok(app.find("Keys"), "the app still takes keys")
    app.press("escape")
    await tick(30_000)
    assert.match(strip(app), /no Educates 4 install$/)
    assert.equal(quits(), 0)
  })

  test("and the explorer show an install that appears later, with no restart", async () => {
    const { app, runner } = await open("no-educates-install", withoutEducates)
    playScenario(runner, "healthy-install")
    await tick(30_000)
    assert.equal(strip(app).trim(), "context kind-educates")
    assert.deepEqual(explorer(app).slice(0, 2), ["▾ Portals", "▾ solo-io  11 environments"])
  })
})
