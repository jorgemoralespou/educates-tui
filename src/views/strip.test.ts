import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, notInstalled, playScenario, recordedFailure, type Scenario } from "../runner/scenario.ts"
import { RESOURCES, startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** The destructive role's palette colour in the default theme: a failing watch's. */
const RED = 1
/** The success role's palette colour in the default theme: a ready resource's. */
const GREEN = 2

/**
 * Runs the whole app on a recorded scenario and a mocked clock, up to the end of the first
 * lists. `script` changes the scenario's commands before the sources start.
 */
async function open(
  name: string,
  script: (runner: FakeRunner, scenario: Scenario) => void = () => {},
  columns = 100,
) {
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
  app = createTestApp({ ...viewer, columns, rows: 30 })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, quits: () => quits }
}

/** Moves the mocked clock on by `ms`, then lets the processes it started answer. */
async function tick(ms: number) {
  mock.timers.tick(ms)
  await flush()
}

/** Scripts every Educates list to fail as kubectl does on a server without the resource type. */
function withoutEducates(runner: FakeRunner, scenario: Scenario) {
  for (const { resource } of RESOURCES) {
    const missing = notInstalled(resource)
    runner.on(scenario.line(["get", resource, "-o", "json"])).fails(missing.stderr, missing.code)
  }
}

/** The explorer's text, inside its border, which ends at the corner on its top row. */
function explorer(app: TestApp) {
  const screen = app.screen()
  const top = app.find("Explorer")?.y ?? 1
  const bottom = app.find("Activity")?.y ?? screen.length
  const border = (screen[top] ?? "").indexOf("╮")
  return screen
    .slice(top + 1, bottom - 1)
    .map((line) => line.slice(1, border).trim())
    .filter((line) => line !== "")
}

function strip(app: TestApp) {
  return app.screen()[0] ?? ""
}

/** The cell of the strip where its word `word` starts. */
function wordCell(app: TestApp, word: string) {
  const at = ` ${strip(app)} `.indexOf(` ${word} `)
  assert.ok(at >= 0, `the strip has the word "${word}": ${strip(app)}`)
  return app.cell(at, 0)
}

describe("the strip", () => {
  afterEach(() => mock.timers.reset())

  test("shows the cluster's phase, mode and services, then the platform's components, each in its condition's colour", async () => {
    const { app } = await open("healthy-install", undefined, 120)
    assert.equal(
      strip(app),
      " context kind-educates · cluster Ready Managed · certs ingress dns policy · secrets sessions lookup",
    )
    for (const word of ["Ready", "certs", "ingress", "policy", "secrets", "sessions", "lookup"]) {
      assert.equal(wordCell(app, word).fg, GREEN, `${word} is drawn as ready`)
    }
    // The cluster reports no DNSReady, as one that manages no DNS doesn't.
    assert.equal(wordCell(app, "dns").dim, true, "dns is drawn as unknown")
    assert.notEqual(wordCell(app, "dns").fg, GREEN)
  })

  test("shows a dash after a resource the cluster doesn't hold, in an unknown resource's colour", async () => {
    const empty = '{"apiVersion": "v1", "items": [], "kind": "List"}\n'
    const { app } = await open(
      "healthy-install",
      (runner, scenario) => {
        for (const resource of ["educatesclusterconfigs.config.educates.dev", "lookupservices.platform.educates.dev"]) {
          runner.on(scenario.line(["get", resource, "-o", "json"])).returns(empty)
        }
      },
      120,
    )
    assert.equal(strip(app), " context kind-educates · cluster – · certs ingress dns policy · secrets sessions lookup –")
    const dashes = [...strip(app)].flatMap((character, at) => (character === "–" ? [at] : []))
    assert.equal(dashes.length, 2)
    for (const at of dashes) {
      assert.equal(app.cell(at, 0).dim, true)
    }
    for (const word of ["certs", "ingress", "policy", "lookup"]) {
      assert.equal(wordCell(app, word).dim, true, `${word} is drawn as unknown`)
    }
    assert.equal(wordCell(app, "secrets").fg, GREEN)
  })

  test("colours a component by its Ready condition as it flips", async () => {
    const played: { flip?: Scenario } = {}
    // The flip's recording has only the installer resources: the others come from the healthy one.
    const { app } = await open(
      "healthy-install",
      (runner) => (played.flip = playScenario(runner, "installer-condition-flip")),
      120,
    )
    const { flip } = played
    assert.ok(flip)
    const line = strip(app)
    const flips = flip.documents.filter((document) => document.watch === "watch.lookupservices")
    assert.equal(wordCell(app, "lookup").fg, GREEN)

    flip.releaseThrough((document) => document === flips[1])
    assert.equal(wordCell(app, "lookup").fg, RED, "lookup is drawn as failed while Ready is False")
    assert.equal(wordCell(app, "sessions").fg, GREEN)
    assert.equal(strip(app), line)

    flip.releaseThrough((document) => document === flips[2])
    assert.equal(wordCell(app, "lookup").fg, GREEN)
  })

  test("is marked while a watch is retrying, in a failing watch's colour, until it recovers", async () => {
    const { app, scenario } = await open("healthy-install")
    assert.doesNotMatch(strip(app), /retrying/)

    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue("watch.trainingportals").fail(lost.stderr, lost.code)
    await flush()
    // The line gives way to the mark, cut with an ellipsis.
    assert.match(strip(app), /…\s+! 1 watch retrying$/)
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
    assert.equal(app.find("Details"), null, "there is no details pane without an install")

    app.press("?")
    assert.ok(app.find("Keys"), "the app still takes keys")
    app.press("escape")
    await tick(30_000)
    assert.match(strip(app), /no Educates 4 install$/)
    assert.equal(quits(), 0)
  })

  test("and the explorer show an install that appears later, with no restart", async () => {
    const { app, runner } = await open("no-educates-install", withoutEducates, 120)
    playScenario(runner, "healthy-install")
    await tick(30_000)
    assert.equal(
      strip(app),
      " context kind-educates · cluster Ready Managed · certs ingress dns policy · secrets sessions lookup",
    )
    assert.deepEqual(explorer(app).slice(0, 2), ["▾ Portals", "▾ solo-io  11 environments"])
    assert.ok(app.find("Details"), "the details pane comes with the install")
  })
})
