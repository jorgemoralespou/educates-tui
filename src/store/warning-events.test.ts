import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, recordedFailure, type Scenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore, PORTALS_ROOT, type StreamEntry } from "./store.ts"

/** What kubectl's `get` names for the Warning Events of every namespace. */
const WARNINGS = ["events", "--all-namespaces", "--field-selector", "type=Warning"]
const WATCH = "watch.warning-events"

const PORTAL = "TrainingPortal/solo-io"
const ENVIRONMENT = "WorkshopEnvironment/solo-io-w05"
const SESSION = "WorkshopSession/solo-io-w05-7ctf"
/** The recorded Event's message. */
const PROBE = "Readiness probe errored and resulted in unknown state: rpc error: code = Canceled desc = context canceled"

/** Pods the hand-made Events are about: in the portal's namespace, the environment's and `educates`. */
const PORTAL_POD = { kind: "Pod", name: "training-portal-7d9f" }
const REGISTRY = { kind: "Pod", name: "registry-5c8d" }
const MANAGER = { kind: "Pod", name: "session-manager-6f7c9d-q8x2l" }

/** A time of the day the scenario was recorded, in UTC. */
function on(time: string) {
  return `2026-12-19T${time}Z`
}

/** An Event's entry as one line: its kind and name, then its text. */
function line(entry: StreamEntry) {
  return [entry.kind, entry.name, entry.text].filter((part) => part !== "").join(" ")
}

/** The recorded pod Event of `session-lifecycle`, in each of its watch documents, its count rising to 5. */
function recordedWarnings(scenario: Scenario) {
  const documents = scenario.documents.filter((document) => document.watch === WATCH).map((document) => document.value)
  assert.equal(documents.length, 5)
  return documents
}

/** What a hand-made Event changes in the recorded one. */
interface Changes {
  /** Its own name, which tells it from the others in its namespace. */
  name: string
  namespace: string
  /** What it is about. */
  about: { apiVersion?: string; kind: string; name: string }
  reason?: string
  message?: string
  count?: number
  /** Its last timestamp. */
  last?: string
  resourceVersion?: string
}

/** An Event made from the recorded one `base`, for the attribution rules no recording reaches. */
function warning(base: WatchDocument, changes: Changes, type = "ADDED"): WatchDocument {
  const object = base.object
  return {
    type,
    object: {
      ...object,
      metadata: {
        ...object.metadata,
        name: changes.name,
        namespace: changes.namespace,
        resourceVersion: changes.resourceVersion ?? `${changes.name}-1`,
      },
      involvedObject: { apiVersion: "v1", ...changes.about, namespace: changes.namespace },
      reason: changes.reason ?? object.reason,
      message: changes.message ?? object.message,
      count: changes.count ?? object.count,
      lastTimestamp: changes.last ?? object.lastTimestamp,
    },
  }
}

/** A `kubectl get events -o json` list of `events`. */
function listOf(events: readonly WatchDocument[]) {
  return `${JSON.stringify({ apiVersion: "v1", items: events.map((event) => event.object), kind: "List" }, null, 4)}\n`
}

/**
 * Plays `session-lifecycle` through the sources into a store, up to its session's creation, with
 * the Warning Events listed first as `launch` gives them.
 */
async function watching(launch?: (base: WatchDocument) => WatchDocument[]) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "session-lifecycle")
  const [base] = recordedWarnings(scenario)
  assert.ok(base)
  if (launch) {
    runner.on(scenario.line(["get", ...WARNINGS, "-o", "json"])).returns(listOf(launch(base)))
  }
  const store = createStore(scenario.context)
  startSources({ runner, context: scenario.context, store })
  await flush()
  const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
  scenario.releaseThrough((document) => document === sessions[0])
  /** The Events' entries. */
  const events = () => store.stream().filter((entry) => entry.source === "event")
  /** Prints a hand-made Event on the watch, and gives the nodes of the entry it makes, if it makes one. */
  const attributed = (changes: Changes) => {
    const before = events().length
    scenario.print(WATCH, warning(base, changes))
    const made = events().slice(before)
    assert.ok(made.length <= 1, "one entry at most")
    return made[0]?.nodes
  }
  return { runner, scenario, store, base, events, attributed }
}

describe("the store's Warning Events", () => {
  afterEach(() => mock.timers.reset())

  test("drop the recorded pod Event, whose namespace no node owns", async () => {
    const { scenario, store, events } = await watching()
    scenario.release()
    assert.deepEqual(events(), [])
    for (const id of [PORTAL, ENVIRONMENT, SESSION, "Health"]) {
      assert.deepEqual(store.events(id), [], id)
    }
  })

  test("give an Event's entry its own time, its reason and message, what it is about and its node", async () => {
    const { events, attributed } = await watching()
    attributed({ name: "portal.1", namespace: "solo-io-ui", about: PORTAL_POD })
    assert.deepEqual(events(), [
      {
        seq: events()[0]?.seq,
        time: Date.parse(on("16:58:23")),
        source: "event",
        kind: "Pod",
        name: "training-portal-7d9f",
        text: `Unhealthy: ${PROBE}`,
        // Drawn in the theme's warning colour.
        group: "progressing",
        nodes: [PORTAL, PORTALS_ROOT],
      },
    ])
  })

  test("give an Event in a portal's namespace to the portal", async () => {
    const { store, attributed } = await watching()
    const nodes = attributed({ name: "portal.1", namespace: "solo-io-ui", about: PORTAL_POD })
    assert.deepEqual(nodes, [PORTAL, PORTALS_ROOT])
    assert.deepEqual(store.events(PORTAL), [
      {
        id: "solo-io-ui/portal.1",
        time: Date.parse(on("16:58:23")),
        reason: "Unhealthy",
        kind: "Pod",
        name: "training-portal-7d9f",
        message: PROBE,
        count: 1,
      },
    ])
  })

  test("give an Event in an environment's namespace to the environment, and relate it to its portal", async () => {
    const { store, attributed } = await watching()
    const nodes = attributed({ name: "env.1", namespace: "solo-io-w05", about: REGISTRY })
    assert.deepEqual(nodes, [ENVIRONMENT, PORTAL, PORTALS_ROOT])
    assert.deepEqual(
      store.events(ENVIRONMENT).map((event) => event.id),
      ["solo-io-w05/env.1"],
    )
    assert.deepEqual(store.events(PORTAL), [], "a portal's Events are its own")
  })

  test("give an Event in an environment's namespace about a session's workshop Deployment or pod to the session", async () => {
    const { store, attributed } = await watching()
    const inEnvironment = (name: string, about: Changes["about"]) => attributed({ name, namespace: "solo-io-w05", about })
    const pod = { kind: "Pod", name: "solo-io-w05-7ctf-f4945b647-f7qtv" }
    const deployment = { apiVersion: "apps/v1", kind: "Deployment", name: "solo-io-w05-7ctf" }
    assert.deepEqual(inEnvironment("pod.1", pod), [SESSION, ENVIRONMENT, PORTAL, PORTALS_ROOT])
    assert.deepEqual(inEnvironment("deploy.1", deployment), [SESSION, ENVIRONMENT, PORTAL, PORTALS_ROOT])
    // Named after no session of the environment.
    const other = { kind: "Pod", name: "solo-io-w05-7ctfx-6b7f9-x2k4p" }
    assert.deepEqual(inEnvironment("pod.2", other), [ENVIRONMENT, PORTAL, PORTALS_ROOT])
    assert.deepEqual(
      store
        .events(SESSION)
        .map((event) => event.id)
        .sort(),
      ["solo-io-w05/deploy.1", "solo-io-w05/pod.1"],
    )
  })

  test("give an Event in a session's namespace to the session", async () => {
    const { store, attributed } = await watching()
    const vcluster = { kind: "Pod", name: "vcluster-0" }
    const nodes = attributed({ name: "session.1", namespace: "solo-io-w05-7ctf", about: vcluster })
    assert.deepEqual(nodes, [SESSION, ENVIRONMENT, PORTAL, PORTALS_ROOT])
    assert.deepEqual(
      store.events(SESSION).map((event) => event.id),
      ["solo-io-w05-7ctf/session.1"],
    )
  })

  test("give a kopf Event about an Educates resource the store holds to its node, wherever it is", async () => {
    const { store, attributed } = await watching()
    const failed = "Handler 'workshop_environment_create' failed with an exception. Will retry."
    const training = "training.educates.dev/v1beta1"
    const environment = { apiVersion: training, kind: "WorkshopEnvironment", name: "solo-io-w05" }
    const kopf = (name: string, about: Changes["about"]) =>
      attributed({ name, namespace: "educates", about, reason: "Error", message: failed })
    assert.deepEqual(kopf("solo-io-w05.1", environment), [ENVIRONMENT, PORTAL, PORTALS_ROOT])
    assert.deepEqual(
      store.events(ENVIRONMENT).map((event) => [event.reason, event.kind, event.name, event.message]),
      [["Error", "WorkshopEnvironment", "solo-io-w05", failed]],
    )

    const lookup = { apiVersion: "platform.educates.dev/v1alpha1", kind: "LookupService", name: "cluster" }
    assert.deepEqual(kopf("cluster.1", lookup), ["Health"])
    // An environment the store doesn't hold has no node.
    const gone = { apiVersion: training, kind: "WorkshopEnvironment", name: "solo-io-w99" }
    assert.equal(kopf("solo-io-w99.1", gone), undefined)
  })

  test("give an Event in educates about anything else to the health strip, and drop one in any other namespace", async () => {
    const { store, events, attributed } = await watching()
    assert.deepEqual(attributed({ name: "manager.1", namespace: "educates", about: MANAGER }), ["Health"])
    assert.deepEqual(
      store.events("Health").map((event) => event.id),
      ["educates/manager.1"],
    )
    const web = { kind: "Pod", name: "web-1" }
    assert.equal(attributed({ name: "other.1", namespace: "default", about: web }), undefined)
    assert.equal(events().length, 1)
  })

  test("add an entry each time an Event's count rises, showing its count, and none for another change", async () => {
    const { scenario, store, events } = await watching()
    // The recorded Event, its count rising from 1 to 5, as if it were about the environment's registry.
    for (const recorded of recordedWarnings(scenario)) {
      scenario.print(WATCH, {
        ...recorded,
        object: { ...recorded.object, metadata: { ...recorded.object.metadata, namespace: "solo-io-w05" } },
      })
    }
    assert.deepEqual(events().map(line), [
      `Pod kagent-lck5z Unhealthy: ${PROBE}`,
      `Pod kagent-lck5z Unhealthy ×2: ${PROBE}`,
      `Pod kagent-lck5z Unhealthy ×3: ${PROBE}`,
      `Pod kagent-lck5z Unhealthy ×4: ${PROBE}`,
      `Pod kagent-lck5z Unhealthy ×5: ${PROBE}`,
    ])
    assert.deepEqual(
      events().map((entry) => entry.time),
      ["16:58:23", "16:58:25", "16:58:27", "16:58:29", "16:58:31"].map((time) => Date.parse(on(time))),
    )

    const last = recordedWarnings(scenario).at(-1)
    assert.ok(last)
    const moved = { ...last.object.metadata, namespace: "solo-io-w05" }
    // Replayed as the watch starts again, then changed without its count rising.
    scenario.print(WATCH, { type: "ADDED", object: { ...last.object, metadata: moved } })
    scenario.print(WATCH, {
      type: "MODIFIED",
      object: { ...last.object, message: "Readiness probe failed", metadata: { ...moved, resourceVersion: "2392500" } },
    })
    assert.equal(events().length, 5)
    assert.deepEqual(
      store.events(ENVIRONMENT).map((event) => [event.count, event.message]),
      [[5, "Readiness probe failed"]],
    )

    scenario.print(WATCH, { type: "DELETED", object: { ...last.object, metadata: moved } })
    assert.deepEqual(store.events(ENVIRONMENT), [], "an Event the cluster let go of leaves its node")
    assert.equal(events().length, 5)
  })

  test("count an Event made through events.k8s.io by its series, at the time the series last saw it", async () => {
    const { scenario, base, events } = await watching()
    const made = warning(base, { name: "scheduler.1", namespace: "solo-io-w05", about: REGISTRY, reason: "FailedScheduling" })
    const { count: _count, ...object } = made.object
    // Such an Event has no count and no timestamps of its own, and its times are to the microsecond.
    const scheduled = { ...object, firstTimestamp: null, lastTimestamp: null, eventTime: "2026-12-19T16:58:23.123456Z" }
    scenario.print(WATCH, { type: "ADDED", object: scheduled })
    const series = { count: 4, lastObservedTime: "2026-12-19T16:59:00.654321Z" }
    const metadata = { ...scheduled.metadata, resourceVersion: "scheduler.1-2" }
    scenario.print(WATCH, { type: "MODIFIED", object: { ...scheduled, metadata, series } })
    assert.deepEqual(
      events().map((entry) => [entry.time, line(entry)]),
      [
        [Date.parse("2026-12-19T16:58:23.123Z"), `Pod registry-5c8d FailedScheduling: ${PROBE}`],
        [Date.parse("2026-12-19T16:59:00.654Z"), `Pod registry-5c8d FailedScheduling ×4: ${PROBE}`],
      ],
    )
  })

  test("list a node's Events newest first", async () => {
    const { store, attributed } = await watching()
    const about = REGISTRY
    attributed({ name: "env.1", namespace: "solo-io-w05", about, last: on("16:50:00"), reason: "BackOff" })
    attributed({ name: "env.2", namespace: "solo-io-w05", about, last: on("16:55:00"), reason: "Failed" })
    attributed({ name: "env.3", namespace: "solo-io-w05", about, last: on("16:40:00"), reason: "FailedMount" })
    assert.deepEqual(
      store.events(ENVIRONMENT).map((event) => event.reason),
      ["Failed", "BackOff", "FailedMount"],
    )
  })

  test("put the Events still in the cluster at launch in the stream in timestamp order, the summary line after them", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse(on("17:00:00")) })
    const { store } = await watching((base) => [
      warning(base, { name: "manager.1", namespace: "educates", about: MANAGER, last: on("16:40:00"), reason: "BackOff" }),
      warning(base, { name: "env.1", namespace: "solo-io-w05", about: REGISTRY, last: on("16:20:00"), count: 3 }),
      // Recorded, and in no node's namespace.
      base,
      warning(base, { name: "portal.1", namespace: "solo-io-ui", about: PORTAL_POD, last: on("16:30:00") }),
    ])
    const summary = "Context kind-educates 1 portal · 11 environments · 0 sessions · 11 workshops"
    assert.deepEqual(
      store.stream().map((entry) => [entry.time, entry.source, line(entry)]),
      [
        [Date.parse(on("16:20:00")), "event", `Pod registry-5c8d Unhealthy ×3: ${PROBE}`],
        [Date.parse(on("16:30:00")), "event", `Pod training-portal-7d9f Unhealthy: ${PROBE}`],
        [Date.parse(on("16:40:00")), "event", `Pod session-manager-6f7c9d-q8x2l BackOff: ${PROBE}`],
        [Date.parse(on("17:00:00")), "app", summary],
        // The session the test releases after the lists.
        [Date.parse(on("17:00:00")), "change", "WorkshopSession solo-io-w05-7ctf created"],
      ],
    )
  })

  test("write the summary line all the same when the Events can't be listed", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "session-lifecycle")
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    runner.on(scenario.line(["get", ...WARNINGS, "-o", "json"])).fails(lost.stderr, lost.code)
    const store = createStore(scenario.context)
    startSources({ runner, context: scenario.context, store })
    await flush()
    assert.deepEqual(
      store.stream().map((entry) => [entry.source, entry.kind, entry.nodes]),
      [
        ["app", "Context", []],
        ["watch", "Event", ["Health"]],
      ],
    )
    assert.match(store.stream()[1]?.text ?? "", /^watch failed, retrying in 1s: /)
  })

  test("report the Events that came or whose count rose while their watch was down, once each", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    /** An Event about the environment's registry. */
    const registry = (base: WatchDocument, changes: Omit<Changes, "namespace" | "about">) =>
      warning(base, { namespace: "solo-io-w05", about: REGISTRY, ...changes })
    const held = (base: WatchDocument) => registry(base, { name: "env.1", last: on("16:20:00") })
    const risen = (base: WatchDocument) => registry(base, { name: "env.2", last: on("16:30:00"), reason: "BackOff" })
    const { runner, scenario, store, base, events } = await watching((first) => [held(first), risen(first)])
    assert.equal(events().length, 2)
    const before = store.stream().length

    const relisted = [
      registry(base, { name: "env.3", last: on("16:58:00"), reason: "FailedMount" }),
      held(base),
      registry(base, { name: "env.2", last: on("16:50:00"), reason: "BackOff", count: 4, resourceVersion: "env.2-2" }),
    ]
    runner.on(scenario.line(["get", ...WARNINGS, "-o", "json"])).returns(listOf(relisted))
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue(WATCH).fail(lost.stderr, lost.code)
    await flush()
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(
      store
        .stream()
        .slice(before)
        .map((entry) => [entry.source, entry.source === "watch" ? entry.text.replace(/:.*/, "") : line(entry)]),
      [
        ["watch", "watch failed, retrying in 1s"],
        ["watch", "watch recovered"],
        ["event", `Pod registry-5c8d BackOff ×4: ${PROBE}`],
        ["event", `Pod registry-5c8d FailedMount: ${PROBE}`],
      ],
    )

    // The new watch replays what the list held.
    for (const replayed of relisted) {
      scenario.print(WATCH, replayed)
    }
    assert.equal(store.stream().length, before + 4)
  })
})
