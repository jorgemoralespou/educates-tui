import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, recordedFailure, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore, HEALTH, PORTALS_ROOT, type StreamEntry, WITHOUT_PORTAL, WORKSHOPS_ROOT } from "./store.ts"

const PORTAL = "TrainingPortal/solo-io"
const ENVIRONMENT = "WorkshopEnvironment/solo-io-w05"
const SESSION = "WorkshopSession/solo-io-w05-7ctf"

/** An entry as one line: its kind and name, then its text. */
function line(entry: StreamEntry) {
  return [entry.kind, entry.name, entry.text].filter((part) => part !== "").join(" ")
}

/** The recorded session's entries: it and its allocation, created, changing phase and deleted. */
const RECORDED_SESSION = [
  "WorkshopSession solo-io-w05-7ctf created",
  "WorkshopSession solo-io-w05-7ctf phase – → Allocating",
  "WorkshopSession solo-io-w05-7ctf phase Allocating → Allocated",
  "WorkshopAllocation solo-io-w05-7ctf created",
  "WorkshopAllocation solo-io-w05-7ctf phase – → Pending",
  "WorkshopAllocation solo-io-w05-7ctf phase Pending → Allocated",
  "WorkshopSession solo-io-w05-7ctf deleted",
  "WorkshopAllocation solo-io-w05-7ctf deleted",
]

const PORTAL_PHASE = "TrainingPortal solo-io phase Running → Failed"
const OTHER_ENVIRONMENT_PHASE = "WorkshopEnvironment solo-io-w01 phase Running → Failed"
const ENVIRONMENT_PHASE = "WorkshopEnvironment solo-io-w05 phase Running → Failed"
const OTHER_SESSION = "WorkshopSession solo-io-w05-x2rk created"
const WITHOUT_PORTAL_ENVIRONMENT = "WorkshopEnvironment educates-tui-orphan created"
const WORKSHOP = "Workshop lab-z99-new created"
const INSTALLER_PHASE = "LookupService cluster phase Ready → Installing"
const PROBE = "Readiness probe errored and resulted in unknown state: rpc error: code = Canceled desc = context canceled"
const PORTAL_EVENT = `Pod training-portal-7d9f Unhealthy: ${PROBE}`
const HEALTH_EVENT = `Pod session-manager-6f7c9d-q8x2l Unhealthy: ${PROBE}`

/**
 * Plays `session-lifecycle` through the sources into a store, then a change to each kind of node
 * made by hand from the recorded objects, one entry each, in this order: the portal's phase, an
 * environment of the portal's other than the session's, the session's environment, another session
 * in it, an environment without a portal, a workshop, an installer resource, an Event in the
 * portal's namespace and one in `educates`.
 */
async function watching() {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "session-lifecycle")
  const store = createStore(scenario.context)
  startSources({ runner, context: scenario.context, store })
  await flush()
  scenario.release()

  /** The last recorded document of a watch about the object `name`. */
  const recorded = (watch: string, name: string) => {
    const found = scenario.documents.findLast(
      (document) => document.watch === watch && document.value.object.metadata.name === name,
    )
    assert.ok(found, `${watch} recorded ${name}`)
    return found.value.object
  }
  const print = (watch: string, document: WatchDocument) => scenario.print(watch, document)
  /**
   * A recorded object with a new resource version and the phase `phase`: an Educates resource's
   * under `status.educates`, an installer resource's under `status`.
   */
  const changed = (watch: string, name: string, phase: string): WatchDocument => {
    const object = recorded(watch, name)
    const status = object.status ?? {}
    const educates = status.educates
    return {
      type: "MODIFIED",
      object: {
        ...object,
        metadata: { ...object.metadata, resourceVersion: `${name}-2` },
        status: educates ? { ...status, educates: { ...educates, phase } } : { ...status, phase },
      },
    }
  }
  /** A recorded object under another name, with `metadata` changed: a new one. */
  const copied = (watch: string, name: string, metadata: Record<string, unknown>): WatchDocument => {
    const object = recorded(watch, name)
    const copy = { ...object, metadata: { ...object.metadata, resourceVersion: "1", ...metadata } }
    delete copy.status
    return { type: "ADDED", object: copy as WatchDocument["object"] }
  }
  const environments = "watch.workshopenvironments"
  print("watch.trainingportals", changed("watch.trainingportals", "solo-io", "Failed"))
  print(environments, changed(environments, "solo-io-w01", "Failed"))
  print(environments, changed(environments, "solo-io-w05", "Failed"))
  print("watch.workshopsessions", copied("watch.workshopsessions", "solo-io-w05-7ctf", { name: "solo-io-w05-x2rk" }))
  const environment = recorded(environments, "solo-io-w01")
  const labels = { ...(environment.metadata.labels as Record<string, string>) }
  delete labels["training.educates.dev/portal.name"]
  print(environments, copied(environments, "solo-io-w01", { name: "educates-tui-orphan", ownerReferences: [], labels }))
  print("watch.workshops", copied("watch.workshops", "lab-a01-kagent-getting-started", { name: "lab-z99-new" }))
  print("watch.lookupservices", changed("watch.lookupservices", "cluster", "Installing"))
  const event = scenario.documents.find((document) => document.watch === "watch.warning-events")?.value
  assert.ok(event)
  /** The recorded Event, renamed and about a pod in `namespace`. */
  const warning = (name: string, namespace: string, pod: string): WatchDocument => ({
    type: "ADDED",
    object: {
      ...event.object,
      metadata: { ...event.object.metadata, name, namespace, resourceVersion: `${name}-1` },
      involvedObject: { apiVersion: "v1", kind: "Pod", name: pod, namespace },
    },
  })
  print("watch.warning-events", warning("portal.1", "solo-io-ui", "training-portal-7d9f"))
  print("watch.warning-events", warning("manager.1", "educates", "session-manager-6f7c9d-q8x2l"))
  /** The lines of the stream that follows `followed`. */
  const following = (followed: string) => store.stream(followed).map(line)
  return { scenario, store, following }
}

describe("the store's follow filter", () => {
  afterEach(() => mock.timers.reset())

  test("keeps every entry when nothing is followed", async () => {
    const { store } = await watching()
    assert.deepEqual(store.stream().map(line), [
      "Context kind-educates 1 portal · 11 environments · 0 sessions · 11 workshops",
      ...RECORDED_SESSION,
      PORTAL_PHASE,
      OTHER_ENVIRONMENT_PHASE,
      ENVIRONMENT_PHASE,
      OTHER_SESSION,
      WITHOUT_PORTAL_ENVIRONMENT,
      WORKSHOP,
      INSTALLER_PHASE,
      PORTAL_EVENT,
      HEALTH_EVENT,
    ])
  })

  test("following a portal keeps its own entries and its environments' and their sessions'", async () => {
    const { following } = await watching()
    assert.deepEqual(following(PORTAL), [
      ...RECORDED_SESSION,
      PORTAL_PHASE,
      OTHER_ENVIRONMENT_PHASE,
      ENVIRONMENT_PHASE,
      OTHER_SESSION,
      PORTAL_EVENT,
    ])
  })
  test("following an environment keeps its own entries and its sessions'", async () => {
    const { following } = await watching()
    assert.deepEqual(following(ENVIRONMENT), [...RECORDED_SESSION, ENVIRONMENT_PHASE, OTHER_SESSION])
  })

  test("following a session keeps its own entries and its allocation's, its deletion included", async () => {
    const { following } = await watching()
    assert.deepEqual(following(SESSION), RECORDED_SESSION)
  })

  test("following the health strip keeps the installer entries, the watches' and the Events attributed to it", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { scenario, following } = await watching()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue("watch.trainingportals").fail(lost.stderr, lost.code)
    await flush()
    assert.deepEqual(following(HEALTH), [
      INSTALLER_PHASE,
      HEALTH_EVENT,
      `TrainingPortal watch failed, retrying in 1s: ${lost.stderr.trim().split("\n").at(-1)}`,
    ])
  })
  test("following a root or the group keeps the entries of every node below it", async () => {
    const { following } = await watching()
    assert.deepEqual(following(PORTALS_ROOT), [
      ...RECORDED_SESSION,
      PORTAL_PHASE,
      OTHER_ENVIRONMENT_PHASE,
      ENVIRONMENT_PHASE,
      OTHER_SESSION,
      PORTAL_EVENT,
    ])
    assert.deepEqual(following(WITHOUT_PORTAL), [WITHOUT_PORTAL_ENVIRONMENT])
    assert.deepEqual(following(WORKSHOPS_ROOT), [WORKSHOP])
  })
})
