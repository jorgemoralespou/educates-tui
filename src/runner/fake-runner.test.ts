import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeRunner } from "./fake-runner.ts"

describe("the fake process runner", () => {
  test("returns the output scripted for a command line and records the start", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config current-context").returns("kind-educates\n")
    let stdout = ""
    const handle = runner.start("kubectl", ["config", "current-context"], {
      onStdout: (chunk) => (stdout += chunk),
    })
    assert.deepEqual(await handle.exited, { code: 0, stderr: "", notFound: false, stopped: false })
    assert.equal(stdout, "kind-educates\n")
    assert.deepEqual(runner.started, ["kubectl config current-context"])
  })

  test("fails a command line with stderr and an exit code", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config current-context").fails("error: current-context is not set\n", 1)
    const handle = runner.start("kubectl", ["config", "current-context"])
    assert.deepEqual(await handle.exited, {
      code: 1,
      stderr: "error: current-context is not set\n",
      notFound: false,
      stopped: false,
    })
  })

  test("releases output on cue, then ends cleanly on cue", async () => {
    const runner = createFakeRunner()
    const cue = runner.on("kubectl get workshops --watch").cue()
    const chunks: string[] = []
    const watch = runner.start("kubectl", ["get", "workshops", "--watch"], {
      onStdout: (chunk) => chunks.push(chunk),
    })
    cue.print('{"type": "ADDED"}')
    cue.print('{"type": "MODIFIED"}')
    assert.deepEqual(chunks, ['{"type": "ADDED"}', '{"type": "MODIFIED"}'])
    assert.deepEqual(runner.running(), [watch])

    cue.end()
    assert.deepEqual(await watch.exited, { code: 0, stderr: "", notFound: false, stopped: false })
  })

  test("fails a cued process with stderr and an exit code", async () => {
    const runner = createFakeRunner()
    const cue = runner.on("kubectl get workshops --watch").cue()
    const watch = runner.start("kubectl", ["get", "workshops", "--watch"])
    cue.fail("error: the server has asked for the client to provide credentials\n", 1)
    assert.deepEqual(await watch.exited, {
      code: 1,
      stderr: "error: the server has asked for the client to provide credentials\n",
      notFound: false,
      stopped: false,
    })
  })

  test("ends a cued process as a signal from outside does, with no exit code", async () => {
    const runner = createFakeRunner()
    const cue = runner.on("kubectl get workshops --watch").cue()
    const watch = runner.start("kubectl", ["get", "workshops", "--watch"])
    cue.kill()
    assert.deepEqual(await watch.exited, { code: null, stderr: "", notFound: false, stopped: false })
    assert.deepEqual(runner.stopped, [])
  })

  test("never answers a command line that hangs, until it is stopped", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl get workshops --watch").hangs()
    runner.on("kubectl config current-context").returns("kind-educates\n")
    const watch = runner.start("kubectl", ["get", "workshops", "--watch"])
    await runner.start("kubectl", ["config", "current-context"]).exited
    assert.deepEqual(runner.running(), [watch])

    watch.stop()
    // As kubectl ends on the SIGTERM a stop sends.
    assert.deepEqual(await watch.exited, { code: 1, stderr: "", notFound: false, stopped: true })
    assert.deepEqual(runner.running(), [])
    assert.deepEqual(runner.stopped, ["kubectl get workshops --watch"])
  })

  test("stops every process still running, and records only those", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl get workshops --watch").hangs()
    runner.on("kubectl get trainingportals --watch").hangs()
    runner.on("kubectl config current-context").returns("kind-educates\n")
    await runner.start("kubectl", ["config", "current-context"]).exited
    runner.start("kubectl", ["get", "workshops", "--watch"])
    runner.start("kubectl", ["get", "trainingportals", "--watch"])

    runner.stopAll()
    assert.deepEqual(runner.stopped, [
      "kubectl get workshops --watch",
      "kubectl get trainingportals --watch",
    ])
    assert.deepEqual(runner.running(), [])
  })

  test("reports a command line whose command isn't on the PATH", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl config current-context").missing()
    const handle = runner.start("kubectl", ["config", "current-context"])
    assert.deepEqual(await handle.exited, { code: null, stderr: "", notFound: true, stopped: false })
  })

  test("records the text written to each command's stdin", async () => {
    const runner = createFakeRunner()
    runner.on("pbcopy").returns("")
    await runner.start("pbcopy", [], { stdin: "my-portal" }).exited
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "my-portal" }])
  })

  test("logs every start and every stop of a running process in the order they came", async () => {
    const runner = createFakeRunner()
    runner.on("kubectl get workshops --watch").hangs()
    runner.on("kubectl config current-context").returns("kind-educates\n")
    const watch = runner.start("kubectl", ["get", "workshops", "--watch"])
    await runner.start("kubectl", ["config", "current-context"]).exited
    watch.stop()
    watch.stop()
    assert.deepEqual(runner.log, [
      "start kubectl get workshops --watch",
      "start kubectl config current-context",
      "stop kubectl get workshops --watch",
    ])
  })

  test("refuses a command line nothing scripted", () => {
    const runner = createFakeRunner()
    assert.throws(() => runner.start("kubectl", ["delete", "workshops", "--all"]), {
      message: 'the fake runner has no script for "kubectl delete workshops --all"',
    })
  })
})
