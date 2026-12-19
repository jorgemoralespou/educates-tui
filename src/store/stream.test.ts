import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { afterEach, describe, mock, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, notInstalled, playScenario, recordedFailure } from "../runner/scenario.ts"
import { RESOURCES, startSources } from "../sources/sources.ts"
import { createStore, PORTALS_ROOT, type StreamEntry, WITHOUT_PORTAL } from "./store.ts"

const PORTALS = "trainingportals.training.educates.dev"

/** An entry as one line: its kind and name, then its text. */
function line(entry: StreamEntry) {
  return [entry.kind, entry.name, entry.text].filter((part) => part !== "").join(" ")
}

/** The recorded list of a scenario's kind, as kubectl printed it before the watches started. */
function recordedList(scenario: string, resource: string) {
  return readFileSync(new URL(`../../test/fixtures/${scenario}/list-before.${resource}.out`, import.meta.url), "utf8")
}

/** Plays a recorded scenario through the sources into a store, up to the end of the lists. */
async function watching(name: string) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore(scenario.context)
  startSources({ runner, context: scenario.context, store })
  await flush()
  /** The entries after the summary line. */
  const since = () => store.stream().slice(1)
  return { runner, scenario, store, since }
}

describe("the store's stream", () => {
  afterEach(() => mock.timers.reset())

  test("reports a resource created, its phase changing, and its deletion, and no other change", async () => {
    const { scenario, since } = await watching("session-lifecycle")
    scenario.release()
    assert.deepEqual(since().map(line), [
      "WorkshopSession solo-io-w05-7ctf created",
      "WorkshopSession solo-io-w05-7ctf phase – → Allocating",
      "WorkshopSession solo-io-w05-7ctf phase Allocating → Allocated",
      "WorkshopAllocation solo-io-w05-7ctf created",
      "WorkshopAllocation solo-io-w05-7ctf phase – → Pending",
      "WorkshopAllocation solo-io-w05-7ctf phase Pending → Allocated",
      "WorkshopSession solo-io-w05-7ctf deleted",
      "WorkshopAllocation solo-io-w05-7ctf deleted",
    ])
  })

  test("gives each entry its time, its source, its phase group and the nodes it relates to", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
    const { scenario, since } = await watching("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    mock.timers.tick(2000)
    scenario.release()
    const session = [
      "WorkshopSession/solo-io-w05-7ctf",
      "WorkshopEnvironment/solo-io-w05",
      "TrainingPortal/solo-io",
      PORTALS_ROOT,
    ]
    assert.deepEqual(since()[0], {
      seq: 1,
      time: 1_000_000,
      source: "change",
      kind: "WorkshopSession",
      name: "solo-io-w05-7ctf",
      text: "created",
      group: "unknown",
      nodes: session,
    })
    assert.deepEqual(
      since().map((entry) => [entry.seq, entry.time, entry.source, entry.group, entry.nodes]),
      [
        [1, 1_000_000, "change", "unknown", session],
        [2, 1_002_000, "change", "progressing", session],
        [3, 1_002_000, "change", "ready", session],
        // An allocation is shown with its session.
        [4, 1_002_000, "change", "unknown", session],
        [5, 1_002_000, "change", "progressing", session],
        [6, 1_002_000, "change", "ready", session],
        // What was deleted has no phase.
        [7, 1_002_000, "change", undefined, session],
        [8, 1_002_000, "change", undefined, session],
      ],
    )
  })

  test("reports an installer resource's phase change, and each condition whose status changed, with its reason and message", async () => {
    const runner = createFakeRunner()
    playScenario(runner, "healthy-install")
    // The flip's recording has only the installer resources: the others come from the healthy one.
    const flip = playScenario(runner, "installer-condition-flip")
    const store = createStore(flip.context)
    startSources({ runner, context: flip.context, store })
    await flush()
    flip.release()
    assert.deepEqual(
      store
        .stream()
        .slice(1)
        .map((entry) => [entry.source, line(entry), entry.group, entry.nodes]),
      [
        ["change", "LookupService cluster phase Ready → Installing", "failed", ["Health"]],
        [
          "change",
          "LookupService cluster condition Ready True → False: WaitingForDeployment · lookup-service Deployment has not rolled out yet",
          "failed",
          ["Health"],
        ],
        ["change", "LookupService cluster phase Installing → Ready", "ready", ["Health"]],
        [
          "change",
          "LookupService cluster condition Ready False → True: LookupServiceReady · lookup-service is installed and rolled out",
          "ready",
          ["Health"],
        ],
      ],
    )
  })

  test("reports a watch's failure, each retry that fails, and its recovery", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { runner, scenario, since } = await watching("healthy-install")
    const list = runner.on(scenario.line(["get", PORTALS, "-o", "json"]))
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    const error = "The connection to the server 127.0.0.1:1 was refused - did you specify the right host or port?"
    list.fails(lost.stderr, lost.code)
    scenario.cue("watch.trainingportals").fail(lost.stderr, lost.code)
    await flush()
    mock.timers.tick(1000)
    await flush()
    list.returns(recordedList("healthy-install", "trainingportals"))
    mock.timers.tick(2000)
    await flush()
    assert.deepEqual(
      since().map((entry) => [entry.time, entry.source, line(entry), entry.group, entry.nodes]),
      [
        [0, "watch", `TrainingPortal watch failed, retrying in 1s: ${error}`, "failed", ["Health"]],
        [1000, "watch", `TrainingPortal retry 1 failed, retrying in 2s: ${error}`, "failed", ["Health"]],
        [3000, "watch", "TrainingPortal watch recovered", "ready", ["Health"]],
      ],
    )
  })

  test("reports what changed while a watch was down once it reconnects, one entry each, and nothing twice", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { runner, scenario, since } = await watching("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    const recorded = sessions[2]?.value
    assert.ok(recorded)
    const session = (name: string, phase: string) => ({
      ...recorded.object,
      metadata: { ...recorded.object.metadata, name, resourceVersion: `${name}-1` },
      status: { educates: { phase } },
    })
    scenario.releaseThrough((document) => document === sessions[1])
    scenario.print("watch.workshopsessions", { type: "ADDED", object: session("solo-io-w05-gone", "Available") })
    const before = since().length

    // While the watch is down, the recorded session turns Allocated, one session goes and another comes.
    const allocated = recorded.object
    const added = session("solo-io-w05-new1", "Allocating")
    const items = JSON.stringify({ apiVersion: "v1", items: [allocated, added], kind: "List" })
    runner.on(scenario.line(["get", "workshopsessions.training.educates.dev", "-o", "json"])).returns(`${items}\n`)
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue("watch.workshopsessions").fail(lost.stderr, lost.code)
    await flush()
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(since().slice(before).map(line), [
      `WorkshopSession watch failed, retrying in 1s: ${lost.stderr.trim().split("\n").at(-1)}`,
      "WorkshopSession watch recovered",
      "WorkshopSession solo-io-w05-gone deleted",
      "WorkshopSession solo-io-w05-7ctf phase Allocating → Allocated",
      "WorkshopSession solo-io-w05-new1 created in phase Allocating",
    ])

    // The new watch replays what the list held, then the rest of the recording arrives.
    const reported = since().length
    scenario.print("watch.workshopsessions", { type: "ADDED", object: allocated })
    scenario.print("watch.workshopsessions", { type: "ADDED", object: added })
    scenario.release()
    assert.deepEqual(
      since()
        .slice(reported)
        .filter((entry) => entry.kind === "WorkshopSession")
        .map(line),
      ["WorkshopSession solo-io-w05-7ctf deleted"],
    )
  })

  test("reports a resource type the server doesn't have once, not at each look, and its install when it comes", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "no-educates-install")
    for (const { resource } of RESOURCES) {
      const missing = notInstalled(resource)
      runner.on(scenario.line(["get", resource, "-o", "json"])).fails(missing.stderr, missing.code)
    }
    const store = createStore(scenario.context)
    startSources({ runner, context: scenario.context, store })
    await flush()
    mock.timers.tick(30_000)
    await flush()
    assert.equal(store.install(), "not-installed")
    assert.deepEqual(
      store.stream().map((entry) => [entry.time, entry.source, line(entry), entry.group, entry.nodes]),
      RESOURCES.map(({ kind }) => [
        0,
        "watch",
        `${kind} resource type not installed, looking again every 30s`,
        "unknown",
        ["Health"],
      ]),
    )

    // The install comes: each resource type's list is a baseline, and the summary line follows.
    playScenario(runner, "healthy-install")
    mock.timers.tick(30_000)
    await flush()
    const after = store.stream().slice(RESOURCES.length)
    assert.deepEqual(
      after.filter((entry) => entry.source === "watch").map((entry) => [entry.time, line(entry), entry.group]),
      RESOURCES.map(({ kind }) => [60_000, `${kind} resource type installed`, "ready"]),
    )
    assert.deepEqual(
      after.filter((entry) => entry.source !== "watch").map(line),
      ["Context kind-educates 1 portal · 11 environments · 0 sessions · 11 workshops"],
    )
  })

  test("makes no entry for the training resources' changes on a cluster with no Educates 4 install", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    // An Educates 3.x cluster: the training resource types, without the installer's.
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const installer = RESOURCES.filter(({ resource }) => !resource.endsWith(".training.educates.dev"))
    for (const { resource } of installer) {
      const missing = notInstalled(resource)
      runner.on(scenario.line(["get", resource, "-o", "json"])).fails(missing.stderr, missing.code)
    }
    const store = createStore(scenario.context)
    startSources({ runner, context: scenario.context, store })
    await flush()
    assert.equal(store.install(), "not-installed")

    const environment = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")?.value
    assert.ok(environment)
    const { object } = environment
    scenario.print("watch.workshopenvironments", {
      type: "MODIFIED",
      object: { ...object, metadata: { ...object.metadata, resourceVersion: "1" }, status: { educates: { phase: "Failed" } } },
    })
    scenario.print("watch.workshopenvironments", { type: "DELETED", object })
    assert.deepEqual(
      store
        .stream()
        .filter((entry) => entry.source === "change")
        .map(line),
      [],
    )
  })

  test("keeps at most 10,000 entries, dropping the oldest", async () => {
    const { scenario, store } = await watching("healthy-install")
    const recorded = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")?.value
    assert.ok(recorded)
    // The summary line, then 10,005 phase changes.
    for (let change = 1; change <= 10_005; change++) {
      scenario.print("watch.workshopenvironments", {
        type: "MODIFIED",
        object: {
          ...recorded.object,
          metadata: { ...recorded.object.metadata, resourceVersion: String(change) },
          status: { educates: { phase: change % 2 === 1 ? "Failed" : "Running" } },
        },
      })
    }
    const stream = store.stream()
    assert.equal(stream.length, 10_000)
    assert.deepEqual(
      [stream[0], stream.at(-1)].map((entry) => entry && [entry.seq, line(entry)]),
      [
        [6, "WorkshopEnvironment solo-io-w01 phase Failed → Running"],
        [10_005, "WorkshopEnvironment solo-io-w01 phase Running → Failed"],
      ],
    )
  })

  test("gives an environment's phase change its new message, and relates the environment to its portal or to the group", async () => {
    const { runner, scenario, since } = await watching("throwaway-environments")
    scenario.release()
    // The same environments, recorded later: the failing one turns Failed, then both are deleted.
    playScenario(runner, "failing-environment").release()
    const orphan = ["WorkshopEnvironment/educates-tui-fixture-orphan", WITHOUT_PORTAL]
    const failing = ["WorkshopEnvironment/educates-tui-fixture-failing", WITHOUT_PORTAL]
    const missing = "Workshop educates-tui-missing-workshop is not available."
    assert.deepEqual(
      since().map((entry) => [line(entry), entry.group, entry.nodes]),
      [
        ["WorkshopEnvironment educates-tui-fixture-orphan created", "unknown", orphan],
        ["WorkshopEnvironment educates-tui-fixture-failing created", "unknown", failing],
        [`WorkshopEnvironment educates-tui-fixture-failing phase – → Pending: ${missing}`, "progressing", failing],
        ["WorkshopEnvironment educates-tui-fixture-orphan phase – → Running", "ready", orphan],
        [`WorkshopEnvironment educates-tui-fixture-failing phase Pending → Failed: ${missing}`, "failed", failing],
        ["WorkshopEnvironment educates-tui-fixture-orphan deleted", undefined, orphan],
        ["WorkshopEnvironment educates-tui-fixture-failing deleted", undefined, failing],
      ],
    )

    const owned = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")?.value
    assert.ok(owned)
    scenario.print("watch.workshopenvironments", {
      type: "MODIFIED",
      object: {
        ...owned.object,
        metadata: { ...owned.object.metadata, resourceVersion: "1" },
        status: { educates: { phase: "Failed" } },
      },
    })
    assert.deepEqual(
      since()
        .slice(-1)
        .map((entry) => [line(entry), entry.nodes]),
      [
        [
          "WorkshopEnvironment solo-io-w01 phase Running → Failed",
          ["WorkshopEnvironment/solo-io-w01", "TrainingPortal/solo-io", PORTALS_ROOT],
        ],
      ],
    )
  })

  test("takes a kind's first list as its baseline though a node of that kind was looked for before it came in", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "session-lifecycle")
    const environments = runner.on(scenario.line(["get", "workshopenvironments.training.educates.dev", "-o", "json"])).cue()
    const allocations = runner.on(scenario.line(["get", "workshopallocations.training.educates.dev", "-o", "json"])).cue()
    const store = createStore(scenario.context)
    startSources({ runner, context: scenario.context, store })
    await flush()

    // A session arrives, and its details are asked for, while its environment and allocation aren't listed yet.
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    assert.ok(store.details("WorkshopSession/solo-io-w05-7ctf"))
    const allocation = scenario.documents.find((document) => document.watch === "watch.workshopallocations")?.value
    assert.ok(allocation)
    environments.print(recordedList("session-lifecycle", "workshopenvironments"))
    environments.end()
    allocations.print(JSON.stringify({ apiVersion: "v1", items: [allocation.object], kind: "List" }))
    allocations.end()
    await flush()
    assert.deepEqual(
      store
        .stream()
        .filter((entry) => entry.kind === "WorkshopEnvironment" || entry.kind === "WorkshopAllocation")
        .map(line),
      [],
    )
  })

  test("takes each kind's first list as a baseline, summed up in one line once every kind's is in", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const portals = runner.on(scenario.line(["get", PORTALS, "-o", "json"])).cue()
    const store = createStore(scenario.context)
    startSources({ runner, context: scenario.context, store })
    await flush()
    assert.deepEqual(store.stream(), [], "the portals' list is not in yet")

    mock.timers.tick(500)
    portals.print(recordedList("healthy-install", "trainingportals"))
    portals.end()
    await flush()
    assert.deepEqual(store.stream(), [
      {
        seq: 0,
        time: 1_000_500,
        source: "app",
        kind: "Context",
        name: "kind-educates",
        text: "1 portal · 11 environments · 0 sessions · 11 workshops",
        group: undefined,
        nodes: [],
      },
    ])
  })
})
