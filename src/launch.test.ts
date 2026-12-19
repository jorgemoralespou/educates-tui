import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { launch } from "./launch.ts"
import { createFakeRunner } from "./runner/fake-runner.ts"

describe("launching educates-tui", () => {
  test("--help prints the usage and exits 0 without running kubectl", async () => {
    const runner = createFakeRunner()
    const launched = await launch(["--help"], runner)
    assert(launched.kind === "exit")
    assert.equal(launched.code, 0)
    assert.match(launched.stdout, /^Usage: educates-tui \[--context <name>\]\n/)
    assert.equal(launched.stderr, "")
    assert.deepEqual(runner.started, [])
  })

  test("exits 1 with a message when kubectl isn't on the PATH", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config current-context").missing()
    assert.deepEqual(await launch([], runner), {
      kind: "exit",
      code: 1,
      stdout: "",
      stderr: "educates-tui: kubectl is not on the PATH. Install kubectl or add it to the PATH.\n",
    })
  })

  test("exits 1 with a message when the kubeconfig has no context of that name", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config get-contexts -o name").returns("kind-educates\nkind-other\n")
    assert.deepEqual(await launch(["--context", "kind-missing"], runner), {
      kind: "exit",
      code: 1,
      stdout: "",
      stderr:
        'educates-tui: the kubeconfig has no context named "kind-missing". Its contexts: kind-educates, kind-other.\n',
    })
  })

  test("exits 1 when kubectl isn't on the PATH to check a --context", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config get-contexts -o name").missing()
    const launched = await launch(["--context", "kind-educates"], runner)
    assert(launched.kind === "exit")
    assert.equal(launched.code, 1)
    assert.equal(
      launched.stderr,
      "educates-tui: kubectl is not on the PATH. Install kubectl or add it to the PATH.\n",
    )
  })

  test("exits 1 with kubectl's error when there is no current context", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config current-context").fails("error: current-context is not set\n", 1)
    const launched = await launch([], runner)
    assert(launched.kind === "exit")
    assert.equal(launched.code, 1)
    assert.equal(
      launched.stderr,
      "educates-tui: kubectl can't give the current context (error: current-context is not set). Pass --context <name>.\n",
    )
  })

  test("exits 1 with kubectl's error when it can't list the contexts", async () => {
    const runner = createFakeRunner()
    runner
      .on("kubectl config get-contexts -o name")
      .fails("error: error loading config file \"/tmp/broken\": yaml: line 3: mapping values are not allowed\n", 1)
    const launched = await launch(["--context", "kind-educates"], runner)
    assert(launched.kind === "exit")
    assert.equal(launched.code, 1)
    assert.equal(
      launched.stderr,
      'educates-tui: kubectl can\'t list the contexts (error: error loading config file "/tmp/broken": yaml: line 3: mapping values are not allowed).\n',
    )
  })

  test("exits 2 on an argument it doesn't know, or --context without a name", async () => {
    for (const argv of [["--bogus"], ["--context"], ["kind-educates"]]) {
      const runner = createFakeRunner()
      const launched = await launch(argv, runner)
      assert(launched.kind === "exit")
      assert.equal(launched.code, 2, argv.join(" "))
      assert.match(launched.stderr, /^educates-tui: .+\nRun educates-tui --help for the usage\.\n$/)
      assert.deepEqual(runner.started, [])
    }
  })
})
