import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { createStore } from "../store/store.ts"
import { startSources } from "./sources.ts"

/** Each watch's state, by kind, as the store gives them. */
function states(store: ReturnType<typeof createStore>) {
  return Object.fromEntries(store.watches().map((watch) => [watch.kind, watch.state.state]))
}

describe("the watches", () => {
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
})
