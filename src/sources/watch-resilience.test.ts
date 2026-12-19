import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, notInstalled, playScenario, recordedFailure } from "../runner/scenario.ts"
import { createStore, type Store } from "../store/store.ts"
import { RESOURCES, startSources } from "./sources.ts"

type Kind = ReturnType<Store["watches"]>[number]["kind"]

const PORTALS = "trainingportals.training.educates.dev"
const ENVIRONMENTS = "workshopenvironments.training.educates.dev"
const CLUSTER_CONFIGS = "educatesclusterconfigs.config.educates.dev"
/** Every resource the sources watch. */
const WATCHED = RESOURCES.map((watched) => watched.resource)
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

/** The environments in the store's tree, with their phases. */
function environments(store: Store) {
  return store
    .tree()
    .portals.flatMap((portal) => portal.environments)
    .map((environment) => `${environment.name} ${environment.phase ?? "–"}`)
}

/** Moves the mocked clock on by `ms`, then lets the processes it started answer. */
async function tick(ms: number) {
  mock.timers.tick(ms)
  await flush()
}

/** Plays `healthy-install` on a mocked clock, up to the end of the lists. */
async function healthy() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "healthy-install")
  const store = createStore()
  startSources({ runner, context: scenario.context, store })
  await flush()
  const list = scenario.line(["get", PORTALS, "-o", "json"])
  const watch = scenario.cue("watch.trainingportals")
  return { runner, scenario, store, watch, lists: () => runner.started.filter((line) => line === list).length }
}

/**
 * Plays `no-educates-install` on a mocked clock, on a server that has none of the Educates
 * resource types.
 */
async function withoutEducates() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "no-educates-install")
  const list = scenario.line(["get", CLUSTER_CONFIGS, "-o", "json"])
  for (const resource of WATCHED) {
    const missing = notInstalled(resource)
    runner.on(scenario.line(["get", resource, "-o", "json"])).fails(missing.stderr, missing.code)
  }
  const store = createStore()
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { runner, scenario, store, lists: () => runner.started.filter((line) => line === list).length }
}

/**
 * Plays `failing-watch`, where every portal list fails as kubectl does when it can't reach the
 * API server, with the other kinds' lists left hanging.
 */
async function unreachable() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "failing-watch")
  for (const resource of WATCHED.filter((resource) => resource !== PORTALS)) {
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
    const list = runner.on(scenario.line(["get", PORTALS, "-o", "json"])).cue()
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()

    assert.equal(store.watches().length, WATCHED.length)
    const { TrainingPortal, ...others } = states(store)
    assert.equal(TrainingPortal, "starting")
    assert.equal(others.EducatesClusterConfig, "live")
    assert.ok(
      Object.values(others).every((state) => state === "live"),
      `the others: ${JSON.stringify(others)}`,
    )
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

  test("a watch that fails retries the same way, with a fresh list", async () => {
    const { store, watch, lists } = await healthy()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    await tick(10_000)
    watch.fail(lost.stderr, lost.code)
    await flush()
    assert.deepEqual(stateOf(store, "TrainingPortal"), { state: "retrying", error: REFUSED, nextAttempt: 11_000 })

    await tick(1000)
    assert.equal(lists(), 2)
    assert.deepEqual(stateOf(store, "TrainingPortal"), { state: "live" })
  })

  test("the backoff starts over once a watch has stayed up for a minute", async () => {
    const { store, watch } = await healthy()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    /** Fails the portal watch after it has been up `up` ms, and gives the wait before its retry. */
    async function failAfter(up: number) {
      await tick(up)
      watch.fail(lost.stderr, lost.code)
      await flush()
      const state = stateOf(store, "TrainingPortal")
      assert(state?.state === "retrying")
      const wait = state.nextAttempt - Date.now()
      await tick(wait)
      return wait
    }
    assert.deepEqual(
      [await failAfter(10_000), await failAfter(59_999), await failAfter(1000), await failAfter(60_000)],
      [1000, 2000, 4000, 1000],
    )
  })

  test("a watch a signal kills from outside retries as a failure does, with a fresh list", async () => {
    const { store, watch, lists } = await healthy()
    watch.kill()
    await flush()
    assert.deepEqual(stateOf(store, "TrainingPortal"), {
      state: "retrying",
      error: "kubectl was killed by a signal",
      nextAttempt: 1000,
    })
    await tick(1000)
    assert.equal(lists(), 2)
    assert.deepEqual(stateOf(store, "TrainingPortal"), { state: "live" })
  })

  test("the backoff starts over once a watch has stayed up for a minute, though kubectl then ends it cleanly", async () => {
    const { runner, scenario, store, watch } = await healthy()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    for (let failure = 0; failure < 3; failure++) {
      watch.fail(lost.stderr, lost.code)
      await flush()
      const state = stateOf(store, "TrainingPortal")
      assert(state?.state === "retrying")
      await tick(state.nextAttempt - Date.now())
    }

    // Up for a minute, then ended by the server, with the list after it failing.
    await tick(60_000)
    runner.on(scenario.line(["get", PORTALS, "-o", "json"])).fails(lost.stderr, lost.code)
    watch.end()
    await flush()
    const state = stateOf(store, "TrainingPortal")
    assert(state?.state === "retrying")
    assert.equal(state.nextAttempt - Date.now(), 1000)
  })

  test("a watch kubectl ends cleanly starts over at once with a fresh list, and isn't a failure", async () => {
    const { store, watch, lists } = await healthy()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    watch.fail(lost.stderr, lost.code)
    await flush()
    await tick(1000)
    const seen: string[] = []
    store.listen(() => seen.push(stateOf(store, "TrainingPortal")?.state ?? ""))

    watch.end()
    await flush()
    assert.equal(lists(), 3)
    assert.ok(!seen.includes("retrying"), `the states seen: ${seen.join(", ")}`)
    assert.deepEqual(stateOf(store, "TrainingPortal"), { state: "live" })

    // The second failure, not the third: the clean end didn't count.
    watch.fail(lost.stderr, lost.code)
    await flush()
    const state = stateOf(store, "TrainingPortal")
    assert(state?.state === "retrying")
    assert.equal(state.nextAttempt - Date.now(), 2000)
  })

  test("a reconnect applies what changed while the watch was down, and reports each change once", async () => {
    const { runner, scenario, store } = await healthy()
    const [gone, failing, kept, ...rest] = scenario.documents
      .filter((document) => document.watch === "watch.workshopenvironments")
      .map((document) => document.value.object)
    assert.ok(gone && failing && kept)
    const reported: string[] = []
    store.listen((changes) => reported.push(...changes.map((change) => `${change.change} ${change.name}`)))
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue("watch.workshopenvironments").fail(lost.stderr, lost.code)
    await flush()

    // While the watch is down, one environment goes, one fails and a new one starts.
    const failed = {
      ...failing,
      metadata: { ...failing.metadata, resourceVersion: "999999" },
      status: { educates: { ...failing.status?.educates, phase: "Failed" } },
    }
    const added = { ...kept, metadata: { ...kept.metadata, name: "solo-io-w99", resourceVersion: "999998" } }
    const listed = [failed, kept, ...rest, added]
    runner
      .on(scenario.line(["get", ENVIRONMENTS, "-o", "json"]))
      .returns(JSON.stringify({ apiVersion: "v1", items: listed, kind: "List" }, null, 4))
    await tick(1000)

    assert.deepEqual(reported.sort(), [
      `changed ${failing.metadata.name}`,
      "created solo-io-w99",
      `deleted ${gone.metadata.name}`,
    ])
    const held = environments(store)
    assert.equal(held.length, 11)
    assert.ok(held.includes(`${failing.metadata.name} Failed`))
    assert.ok(held.includes("solo-io-w99 Running"))
    assert.ok(!held.some((environment) => environment.startsWith(`${gone.metadata.name} `)))

    // The new watch replays the listing as ADDED events, which report nothing again.
    reported.length = 0
    for (const object of listed) {
      scenario.print("watch.workshopenvironments", { type: "ADDED", object })
    }
    assert.deepEqual(reported, [])
    assert.deepEqual(environments(store), held)
  })

  test("a resource type the server doesn't have is not installed, and is tried again every 30 seconds", async () => {
    const { store, lists } = await withoutEducates()
    assert.deepEqual(stateOf(store, "EducatesClusterConfig"), { state: "not-installed" })
    for (const tries of [2, 3, 4]) {
      await tick(29_999)
      assert.equal(lists(), tries - 1)
      await tick(1)
      assert.equal(lists(), tries)
      assert.deepEqual(stateOf(store, "EducatesClusterConfig"), { state: "not-installed" })
    }
  })

  test("a context has no Educates 4 install while the server doesn't have EducatesClusterConfig", async () => {
    const { store } = await withoutEducates()
    assert.equal(store.install(), "not-installed")
  })

  test("an install that appears later fills the tree, with no restart", async () => {
    const { runner, store } = await withoutEducates()
    assert.deepEqual(store.tree(), { portals: [], environmentsWithoutPortal: [], workshops: [] })

    playScenario(runner, "healthy-install")
    await tick(30_000)
    assert.equal(store.install(), "installed")
    assert.deepEqual(new Set(Object.values(states(store))), new Set(["live"]))
    assert.deepEqual(
      store.tree().portals.map((portal) => `${portal.name} ${portal.environments.length}`),
      ["solo-io 11"],
    )
  })

  test("whether a context has an Educates 4 install is unknown until EducatesClusterConfig's list is in", async () => {
    const { store } = await unreachable()
    assert.equal(store.install(), "unknown")
  })

  test("stopping the sources cancels the retries they had waiting", async () => {
    const { runner, sources, attempts } = await unreachable()
    sources.stop()
    await tick(60_000)
    assert.equal(attempts(), 1)
    assert.deepEqual(runner.running(), [])
  })

  test("a watch the runner stops, as on quitting, isn't retried", async () => {
    const { runner, lists } = await healthy()
    runner.stopAll()
    await flush()
    await tick(60_000)
    assert.equal(lists(), 1)
    assert.deepEqual(runner.running(), [])
  })
})
