import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, recordedFailure } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore, type StreamEntry } from "./store.ts"

/** An entry as one line: its kind and name, then its text. */
function line(entry: StreamEntry) {
  return [entry.kind, entry.name, entry.text].filter((part) => part !== "").join(" ")
}

/** A store that holds what `session-lifecycle` recorded on kind-educates, its stream with it. */
async function heldOnKindEducates() {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "session-lifecycle")
  const store = createStore(scenario.context)
  const sources = startSources({ runner, context: scenario.context, store })
  await flush()
  scenario.release()
  sources.stop()
  await flush()
  assert.ok(store.tree().portals.length > 0, "the store holds kind-educates' portals")
  assert.ok(store.stream().length > 1, "the stream holds kind-educates' entries")
  return store
}

describe("the store's reset for a new context", () => {
  test("lets go of every object, watch state and stream entry, and tells its listener", async () => {
    const store = await heldOnKindEducates()
    let notified = 0
    store.listen(() => notified++)

    store.reset("solo-01")
    assert.deepEqual(store.tree(), { portals: [], environmentsWithoutPortal: [], workshops: [] })
    assert.deepEqual(store.stream(), [])
    assert.deepEqual(store.watches(), [])
    assert.equal(store.install(), "unknown")
    assert.equal(store.details("TrainingPortal/solo-io"), null)
    assert.equal(store.health().resources[0]?.object, undefined)
    assert.equal(notified, 1)
  })

  test("takes the new context's first lists as a baseline, summed up in a line that names it", async () => {
    const store = await heldOnKindEducates()
    store.reset("solo-01")
    const runner = createFakeRunner()
    playScenario(runner, "throwaway-environments", "solo-01")
    startSources({ runner, context: "solo-01", store })
    await flush()

    assert.deepEqual(store.stream().map(line), [
      "Context solo-01 1 portal · 11 environments · 0 sessions · 11 workshops",
    ])
    assert.ok(store.stream()[0]?.seq !== 0, "an entry's place in the stream is never used twice")
  })

  test("lets go of the Warning Events, and the next summary line waits for the new context's Events", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "session-lifecycle")
    const recorded = scenario.documents.find((document) => document.watch === "watch.warning-events")?.value
    assert.ok(recorded)
    // The recorded Event, as if it were in the portal's namespace.
    const event = { ...recorded.object, metadata: { ...recorded.object.metadata, namespace: "solo-io-ui" } }
    const warnings = ["events", "--all-namespaces", "--field-selector", "type=Warning"]
    runner.on(scenario.line(["get", ...warnings, "-o", "json"])).returns(`${JSON.stringify({ items: [event] })}\n`)
    const store = createStore(scenario.context)
    const sources = startSources({ runner, context: scenario.context, store })
    await flush()
    sources.stop()
    assert.equal(store.events("TrainingPortal/solo-io").length, 1, "kind-educates' portal has its Event")

    store.reset("solo-01")
    assert.deepEqual(store.events("TrainingPortal/solo-io"), [])
    const next = createFakeRunner()
    playScenario(next, "session-lifecycle", "solo-01")
    const listed = next.on(`kubectl --context solo-01 get ${warnings.join(" ")} -o json`).cue()
    startSources({ runner: next, context: "solo-01", store })
    await flush()
    assert.deepEqual(store.stream(), [], "the summary line waits for solo-01's Events")

    listed.print(`${JSON.stringify({ items: [event] })}\n`)
    listed.end()
    await flush()
    assert.deepEqual(store.stream().map(line), [
      `Pod kagent-lck5z Unhealthy: ${String(recorded.object.message)}`,
      "Context solo-01 1 portal · 11 environments · 0 sessions · 11 workshops",
    ])
  })

  test("forgets the failures of the watches before it, so the new context's watches report no recovery", async () => {
    const store = await heldOnKindEducates()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    store.applyWatchState("TrainingPortal", { state: "retrying", error: lost.stderr.trim(), nextAttempt: 0 })

    store.reset("solo-01")
    store.applyWatchState("TrainingPortal", { state: "live" })
    assert.deepEqual(store.stream().map(line), [])
  })
})
