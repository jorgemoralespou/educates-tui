import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import { createNodeRunner } from "./node-runner.ts"

// The real runner is checked against Node itself as the child process, never kubectl.
const node = process.execPath

/** Whether the process `pid` is still running. */
function isRunning(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Waits up to `ms` for the process `pid` to end, and says whether it did. */
async function ended(pid: number, ms: number) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; ) {
    if (!isRunning(pid)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return !isRunning(pid)
}

describe("the Node process runner", () => {
  test("passes stdout on as it arrives and reports the exit code with stderr", async () => {
    const runner = createNodeRunner()
    const chunks: string[] = []
    const handle = runner.start(
      node,
      [
        "-e",
        `process.stdout.write("first"); setTimeout(() => { process.stdout.write("second"); process.stderr.write("it broke"); process.exit(3) }, 100)`,
      ],
      { onStdout: (chunk) => chunks.push(chunk) },
    )
    const exit = await handle.exited
    assert.deepEqual(chunks, ["first", "second"])
    assert.deepEqual(exit, { code: 3, stderr: "it broke", notFound: false, stopped: false })
  })

  test("writes the stdin text to the process and closes its stdin", async () => {
    const runner = createNodeRunner()
    let stdout = ""
    const handle = runner.start(
      node,
      ["-e", `let text = ""; process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => process.stdout.write(text.toUpperCase()))`],
      { stdin: "copied value", onStdout: (chunk) => (stdout += chunk) },
    )
    assert.equal((await handle.exited).code, 0)
    assert.equal(stdout, "COPIED VALUE")
  })

  test("reports the exit of a process that ends without reading its stdin", async () => {
    const runner = createNodeRunner()
    // More than a pipe holds, so the write is still going when the process ends.
    const handle = runner.start(node, ["-e", "process.exit(3)"], { stdin: "x".repeat(1 << 22) })
    assert.equal((await handle.exited).code, 3)
  })

  test("reports the exit of a process whose child it leaves running, when its output is ignored", async (t) => {
    const runner = createNodeRunner()
    const folder = mkdtempSync(join(tmpdir(), "educates-tui-runner-"))
    const pidFile = join(folder, "child.pid")
    // Should an assertion fail first, the child still ends with the test.
    t.after(() => {
      try {
        process.kill(Number(readFileSync(pidFile, "utf8")))
      } catch {
        // It has ended, or never started.
      }
      rmSync(folder, { recursive: true, force: true })
    })
    // As wl-copy and xclip do: the child serves the clipboard on, holding the stdout it inherited.
    const forks = [
      `const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: true })`,
      `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))`,
      "child.unref()",
    ].join("; ")
    const handle = runner.start(node, ["-e", forks], { stdin: "copied value", ignoreOutput: true })
    const code = await Promise.race([
      handle.exited.then((exit) => exit.code),
      new Promise((resolve) => setTimeout(() => resolve("still running"), 1500)),
    ])
    assert.equal(code, 0)
    const child = Number(readFileSync(pidFile, "utf8"))
    assert.ok(isRunning(child), "the child serves on after its parent has ended")
    process.kill(child)
    assert.ok(await ended(child, 1000), "the child ends with the test")
  })

  test("tracks the processes it started until they end, and stops one on request", async () => {
    const runner = createNodeRunner()
    const forever = runner.start(node, ["-e", "setInterval(() => {}, 1000)"])
    const brief = runner.start(node, ["-e", ""])
    assert.deepEqual(runner.running(), [forever, brief])

    await brief.exited
    assert.deepEqual(runner.running(), [forever])

    forever.stop()
    const exit = await forever.exited
    assert.deepEqual([exit.code, exit.stopped], [null, true])
    assert.deepEqual(runner.running(), [])
  })

  test("stops every process still running", async () => {
    const runner = createNodeRunner()
    const watches = [
      runner.start(node, ["-e", "setInterval(() => {}, 1000)"]),
      runner.start(node, ["-e", "setInterval(() => {}, 1000)"]),
    ]
    runner.stopAll()
    const exits = await Promise.all(watches.map((watch) => watch.exited))
    assert.deepEqual(
      exits.map((exit) => exit.code),
      [null, null],
    )
    assert.deepEqual(runner.running(), [])
  })

  test("reports a command that isn't on the PATH", async () => {
    const runner = createNodeRunner()
    const handle = runner.start("educates-tui-no-such-command", ["--version"])
    assert.deepEqual(await handle.exited, { code: null, stderr: "", notFound: true, stopped: false })
    assert.deepEqual(runner.running(), [])
  })
})
