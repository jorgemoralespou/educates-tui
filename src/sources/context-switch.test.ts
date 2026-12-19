import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import type { ProcessRunner } from "../runner/process-runner.ts"
import { flush, playScenario, recordedFailure } from "../runner/scenario.ts"
import { createStore } from "../store/store.ts"
import { RESOURCES, startSources } from "./sources.ts"

/** The command lines running, sorted. */
function running(runner: FakeRunner) {
  return runner
    .running()
    .map((handle) => [handle.command, ...handle.args].join(" "))
    .sort()
}

/** A runner on which kind-educates plays `healthy-install` and solo-01 plays `throwaway-environments`. */
function twoContexts() {
  const runner = createFakeRunner()
  const old = playScenario(runner, "healthy-install")
  const next = playScenario(runner, "throwaway-environments", "solo-01")
  return { runner, old, next }
}

describe("the sources' switch to another context", () => {
  afterEach(() => mock.timers.reset())

  test("stop every list and watch on the old context before any starts on the new one, which all name it", async () => {
    const { runner, old } = twoContexts()
    // A list still running when the switch comes.
    runner.on(old.line(["get", "workshops.training.educates.dev", "-o", "json"])).hangs()
    const store = createStore("kind-educates")
    const sources = startSources({ runner, context: "kind-educates", store })
    await flush()
    const before = running(runner)
    const from = runner.log.length

    sources.switchTo("solo-01")
    await flush()
    const log = runner.log.slice(from)
    const firstStart = log.findIndex((entry) => entry.startsWith("start "))
    assert.deepEqual(
      log.slice(0, firstStart).sort(),
      before.map((line) => `stop ${line}`),
    )
    // The Warning Events of every namespace are watched there too, once every first list is in.
    const warnings = "events --all-namespaces --field-selector type=Warning"
    const watched = [...RESOURCES.map(({ resource }) => resource), warnings]
    const lists = watched.map((resource) => `kubectl --context solo-01 get ${resource} -o json`)
    const watches = watched.map(
      (resource) => `kubectl --context solo-01 get ${resource} --watch --output-watch-events -o json`,
    )
    assert.deepEqual(
      log
        .slice(firstStart)
        .filter((entry) => entry.startsWith("start "))
        .map((entry) => entry.slice("start ".length))
        .sort(),
      [...lists, ...watches].sort(),
    )
    assert.deepEqual(running(runner), [...watches].sort())
  })

  test("stop the Warning Event watch, and start it on the new context once its first lists are in", async () => {
    const { runner } = twoContexts()
    const warnings = "get events --all-namespaces --field-selector type=Warning"
    const sources = startSources({ runner, context: "kind-educates", store: createStore("kind-educates") })
    await flush()
    const old = `kubectl --context kind-educates ${warnings} --watch --output-watch-events -o json`
    assert.ok(running(runner).includes(old), "the Warning Events are watched on kind-educates")
    const from = runner.log.length

    sources.switchTo("solo-01")
    await flush()
    assert.deepEqual(
      runner.log.slice(from).filter((entry) => entry.includes(" events ")),
      [
        `stop ${old}`,
        `start kubectl --context solo-01 ${warnings} -o json`,
        `start kubectl --context solo-01 ${warnings} --watch --output-watch-events -o json`,
      ],
    )
  })

  test("reset the store between, so the new context's first lists are its baseline", async () => {
    const { runner, old, next } = twoContexts()
    const store = createStore("kind-educates")
    const sources = startSources({ runner, context: "kind-educates", store })
    await flush()
    old.release()

    sources.switchTo("solo-01")
    await flush()
    next.release()
    const entries = store.stream().map((entry) => `${entry.kind} ${entry.name} ${entry.text}`)
    assert.equal(entries[0], "Context solo-01 1 portal · 11 environments · 0 sessions · 11 workshops")
    assert.ok(!entries.some((entry) => entry.includes("kind-educates")), "no entry names kind-educates")
    assert.ok(
      store.tree().environmentsWithoutPortal.some((environment) => environment.name === "educates-tui-fixture-orphan"),
      "the store holds solo-01's objects",
    )
  })

  test("start no retry on the old context once they have switched", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { runner, old } = twoContexts()
    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    runner.on(old.line(["get", "trainingportals.training.educates.dev", "-o", "json"])).fails(lost.stderr, lost.code)
    const sources = startSources({ runner, context: "kind-educates", store: createStore("kind-educates") })
    await flush()
    const from = runner.started.length

    sources.switchTo("solo-01")
    await flush()
    mock.timers.tick(60_000)
    await flush()
    assert.deepEqual(
      runner.started.slice(from).filter((line) => line.includes("kind-educates")),
      [],
    )
  })

  test("drop what an old watch prints after it was stopped", async () => {
    const { runner, old, next } = twoContexts()
    // kubectl can print what it had in its pipe after it was told to stop.
    const printers = new Map<string, (chunk: string) => void>()
    const capturing: ProcessRunner = {
      start: (command, args, options) => {
        const onStdout = options?.onStdout
        if (onStdout) {
          printers.set([command, ...args].join(" "), onStdout)
        }
        return runner.start(command, args, options)
      },
      running: () => runner.running(),
      stopAll: () => runner.stopAll(),
    }
    const store = createStore("kind-educates")
    const sources = startSources({ runner: capturing, context: "kind-educates", store })
    await flush()
    const environments = "workshopenvironments.training.educates.dev"
    const late = printers.get(old.line(["get", environments, "--watch", "--output-watch-events", "-o", "json"]))
    assert.ok(late, "the environments' watch started on kind-educates")

    sources.switchTo("solo-01")
    await flush()
    const orphan = next.documents.find(({ value }) => value.object.metadata.name === "educates-tui-fixture-orphan")
    assert.ok(orphan, "throwaway-environments records the orphan environment")
    late(`${orphan.text}\n`)
    assert.deepEqual(store.tree().environmentsWithoutPortal, [])
  })
})
