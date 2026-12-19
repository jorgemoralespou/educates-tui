import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { createStore, type Store } from "../store/store.ts"
import { startSources } from "./sources.ts"

type Kind = ReturnType<Store["watches"]>[number]["kind"]

const PORTALS = "trainingportals.training.educates.dev"
const RESOURCES = [
  PORTALS,
  "workshopenvironments.training.educates.dev",
  "workshopsessions.training.educates.dev",
  "educatesclusterconfigs.config.educates.dev",
]
/** The last line of kubectl's stderr in the `failing-watch` recording. */
const REFUSED = "The connection to the server 127.0.0.1:1 was refused - did you specify the right host or port?"

/** Each watch's state, by kind, as the store gives them. */
function states(store: Store) {
  return Object.fromEntries(store.watches().map((watch) => [watch.kind, watch.state.state]))
}

/** The full state of one kind's watch. */
function stateOf(store: Store, kind: Kind) {
  return store.watches().find((watch) => watch.kind === kind)?.state
}

/** Moves the mocked clock on by `ms`, then lets the processes it started answer. */
async function tick(ms: number) {
  mock.timers.tick(ms)
  await flush()
}

/**
 * Plays `failing-watch`, where every portal list fails as kubectl does when it can't reach the
 * API server, with the other kinds' lists left hanging.
 */
async function unreachable() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "failing-watch")
  for (const resource of RESOURCES.slice(1)) {
    runner.on(scenario.line(["get", resource, "-o", "json"])).hangs()
  }
  const store = createStore()
  const sources = startSources({ runner, context: scenario.context, store })
  await flush()
  const list = scenario.line(["get", PORTALS, "-o", "json"])
  return { runner, scenario, store, sources, attempts: () => runner.started.filter((line) => line === list).length }
}

describe("the watches", () => {
  afterEach(() => mock.timers.reset())

  test("start, and go live once their lists are in", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const portals = scenario.line(["get", "trainingportals.training.educates.dev", "-o", "json"])
    const list = runner.on(portals).cue()
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()

    assert.deepEqual(states(store), {
      TrainingPortal: "starting",
      WorkshopEnvironment: "live",
      WorkshopSession: "live",
      EducatesClusterConfig: "live",
    })
    list.print('{"apiVersion": "v1", "items": [], "kind": "List"}\n')
    list.end()
    await flush()
    assert.equal(states(store).TrainingPortal, "live")
  })

  test("a failed list is retrying, with kubectl's last error and when it tries again", async () => {
    const { store } = await unreachable()
    assert.deepEqual(stateOf(store, "TrainingPortal"), { state: "retrying", error: REFUSED, nextAttempt: 1000 })
  })

  test("retry with backoff from 1 second, doubling up to 30 seconds", async () => {
    const { store, attempts } = await unreachable()
    const waits: number[] = []
    for (let retry = 0; retry < 7; retry++) {
      const state = stateOf(store, "TrainingPortal")
      assert(state?.state === "retrying")
      const wait = state.nextAttempt - Date.now()
      waits.push(wait)
      const before = attempts()
      await tick(wait - 1)
      assert.equal(attempts(), before, `retry ${retry + 1} waits ${wait} ms`)
      await tick(1)
      assert.equal(attempts(), before + 1)
    }
    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000])
  })
})
