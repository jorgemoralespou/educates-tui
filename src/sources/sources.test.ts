import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { createStore } from "../store/store.ts"
import { startSources } from "./sources.ts"

const RESOURCES = [
  "trainingportals.training.educates.dev",
  "workshopenvironments.training.educates.dev",
  "workshopsessions.training.educates.dev",
  "workshopallocations.training.educates.dev",
  "workshops.training.educates.dev",
  "educatesclusterconfigs.config.educates.dev",
  "secretsmanagers.platform.educates.dev",
  "sessionmanagers.platform.educates.dev",
  "lookupservices.platform.educates.dev",
]
/** What kubectl's `get` names for the Warning Events of every namespace. */
const WARNINGS = "events --all-namespaces --field-selector type=Warning"

describe("the sources", () => {
  test("list each kind once, then watch it, and the Warning Events of every namespace, all with --context", async () => {
    const runner = createFakeRunner()
    playScenario(runner, "healthy-install")
    startSources({ runner, context: "kind-educates", store: createStore() })
    await flush()

    const lists = [...RESOURCES, WARNINGS].map((resource) => `kubectl --context kind-educates get ${resource} -o json`)
    const watches = [...RESOURCES, WARNINGS].map(
      (resource) => `kubectl --context kind-educates get ${resource} --watch --output-watch-events -o json`,
    )
    assert.deepEqual([...runner.started].sort(), [...lists, ...watches].sort())
    for (const [at, list] of lists.entries()) {
      assert.ok(
        runner.started.indexOf(list) < runner.started.indexOf(watches[at] ?? ""),
        `${list} runs before its watch`,
      )
    }
    assert.deepEqual(
      runner.running().map((handle) => [handle.command, ...handle.args].join(" ")).sort(),
      [...watches].sort(),
    )
  })

  test("don't start a watch before its list has ended", async () => {
    const runner = createFakeRunner()
    playScenario(runner, "healthy-install")
    const portals = "kubectl --context kind-educates get trainingportals.training.educates.dev -o json"
    runner.on(portals).hangs()
    startSources({ runner, context: "kind-educates", store: createStore() })
    await flush()

    assert.ok(runner.started.includes(portals))
    assert.ok(!runner.started.some((line) => line.includes("trainingportals") && line.includes("--watch")))
  })

  test("start the Warning Event watch only once every Educates resource's first list is in", async () => {
    const runner = createFakeRunner()
    playScenario(runner, "healthy-install")
    const portals = runner.on("kubectl --context kind-educates get trainingportals.training.educates.dev -o json").cue()
    startSources({ runner, context: "kind-educates", store: createStore() })
    await flush()
    const warnings = `kubectl --context kind-educates get ${WARNINGS} -o json`
    assert.ok(!runner.started.includes(warnings), "no Event is listed while the portals' list runs")

    portals.print('{"apiVersion": "v1", "items": [], "kind": "List"}\n')
    portals.end()
    await flush()
    assert.deepEqual(
      runner.started.filter((line) => line.includes(" events ")),
      [warnings, `kubectl --context kind-educates get ${WARNINGS} --watch --output-watch-events -o json`],
    )
  })

  test("read kubectl's output as JSON documents, wherever the pieces break", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "session-lifecycle")
    const sessions = "workshopsessions.training.educates.dev"
    const list = runner.on(scenario.line(["get", sessions, "-o", "json"])).cue()
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()

    // An indented list with one session in it, cut inside a line and inside a string.
    const session = scenario.documents.find((document) => document.watch === "watch.workshopsessions")
    assert.ok(session)
    const printed = JSON.stringify({ apiVersion: "v1", kind: "List", items: [session.value.object] }, null, 4)
    const cuts = [7, printed.indexOf("solo-io-w05-7ctf") + 4, printed.length - 3]
    let from = 0
    for (const cut of [...cuts, printed.length]) {
      list.print(printed.slice(from, cut))
      from = cut
    }
    list.print("\n")
    list.end()
    await flush()
    const names = () =>
      store
        .tree()
        .portals[0]?.environments.flatMap((environment) => environment.sessions.map((node) => node.phase ?? "–"))
    assert.deepEqual(names(), ["–"])

    // Two watch events in one piece, then one cut in two.
    const [, allocating, allocated] = scenario.documents
      .filter((document) => document.watch === "watch.workshopsessions")
      .map((document) => document.text)
    assert.ok(allocating && allocated)
    const watch = scenario.line(["get", sessions, "--watch", "--output-watch-events", "-o", "json"])
    assert.ok(runner.started.includes(watch))
    const deleted = JSON.stringify({ ...JSON.parse(allocated), type: "DELETED" })
    scenario.print("watch.workshopsessions", JSON.parse(allocating))
    assert.deepEqual(names(), ["Allocating"])
    const cue = scenario.cue("watch.workshopsessions")
    cue.print(`${allocated}\n${deleted.slice(0, 40)}`)
    assert.deepEqual(names(), ["Allocated"])
    cue.print(`${deleted.slice(40)}\n`)
    assert.deepEqual(names(), [])
  })

  test("stop every list and watch they started", async () => {
    const runner = createFakeRunner()
    playScenario(runner, "healthy-install")
    runner.on("kubectl --context kind-educates get workshopsessions.training.educates.dev -o json").hangs()
    const sources = startSources({ runner, context: "kind-educates", store: createStore() })
    await flush()

    sources.stop()
    await flush()
    assert.deepEqual(runner.running(), [])
    assert.ok(!runner.started.some((line) => line.includes("workshopsessions") && line.includes("--watch")))
  })
})
