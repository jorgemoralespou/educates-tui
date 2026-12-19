import { spawn } from "node:child_process"
import type { ProcessExit, ProcessHandle, ProcessRunner, StartOptions } from "./process-runner.ts"

/** The real runner: each command runs as a child process through `node:child_process`. */
export function createNodeRunner(): ProcessRunner {
  const running: ProcessHandle[] = []

  function start(command: string, args: readonly string[], options: StartOptions = {}): ProcessHandle {
    const output = options.ignoreOutput ? "ignore" : "pipe"
    const child = spawn(command, [...args], {
      stdio: [options.stdin === undefined ? "ignore" : "pipe", output, output],
    })
    if (options.stdin !== undefined) {
      // A process that ends before reading all its stdin fails the write: its exit says how it ended.
      child.stdin?.on("error", () => {})
      child.stdin?.end(options.stdin)
    }
    let stderr = ""
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => options.onStdout?.(chunk))
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk
    })
    let ended = false
    /** Whether `stop` asked the process to end. */
    let stopping = false
    const exited = new Promise<ProcessExit>((resolve) => {
      const end = (exit: ProcessExit) => {
        if (ended) {
          return
        }
        ended = true
        running.splice(running.indexOf(handle), 1)
        resolve(exit)
      }
      child.on("close", (code: number | null) => end({ code, stderr, notFound: false, stopped: stopping }))
      // A process that can't start emits `error` instead: ENOENT when the command isn't found.
      child.on("error", (error: NodeJS.ErrnoException) => {
        const notFound = error.code === "ENOENT"
        end({ code: null, stderr: notFound ? "" : error.message, notFound, stopped: stopping })
      })
    })
    const handle: ProcessHandle = {
      command,
      args,
      exited,
      stop: () => {
        if (!ended) {
          stopping = true
          child.kill()
        }
      },
    }
    running.push(handle)
    return handle
  }

  return {
    start,
    running: () => [...running],
    stopAll: () => {
      for (const handle of [...running]) {
        handle.stop()
      }
    },
  }
}
