import type { ProcessExit, ProcessHandle, ProcessRunner, StartOptions } from "./process-runner.ts"

/** What a scripted command line does each time it starts. */
type Script =
  | { kind: "returns"; stdout: string }
  | { kind: "fails"; stderr: string; code: number }
  | { kind: "hangs" }
  | { kind: "cue" }
  | { kind: "missing" }

/** How a test scripts one command line. */
export interface FakeCommand {
  /** Prints `stdout` and exits 0. */
  returns(stdout: string): void
  /** Writes `stderr` and exits with `code`. */
  fails(stderr: string, code: number): void
  /** Never answers: the process runs until it is stopped. */
  hangs(): void
  /** Answers only when the test says, through the cue returned. */
  cue(): Cue
  /** Fails to start, as a command that isn't on the PATH does. */
  missing(): void
}

/** Drives the newest running process of a cued command line. */
export interface Cue {
  /** Passes `stdout` to the process's reader now. */
  print(stdout: string): void
  /** Exits 0. */
  end(): void
  /** Writes `stderr` and exits with `code`. */
  fail(stderr: string, code: number): void
  /** Ends as a process a signal from outside the app kills: with no exit code. */
  kill(): void
}

export interface FakeRunner extends ProcessRunner {
  /** Scripts a command line: the command and its arguments joined by spaces. */
  on(line: string): FakeCommand
  /** The command lines started, oldest first. */
  readonly started: readonly string[]
  /** The command lines stopped while they ran, oldest first. */
  readonly stopped: readonly string[]
  /** Every start and every stop of a running process, oldest first, as `start <line>` or `stop <line>`. */
  readonly log: readonly string[]
  /** The text written to each command's stdin, oldest first. */
  readonly stdin: readonly { line: string; text: string }[]
}

/** One started process: its handle, and how the script ends it. */
interface FakeProcess {
  line: string
  handle: ProcessHandle
  print: (stdout: string) => void
  end: (exit: ProcessExit) => void
}

/**
 * A process runner for tests, scripted per command line. It starts no process: each start plays
 * its line's script and records what the app asked for.
 */
export function createFakeRunner(): FakeRunner {
  const scripts = new Map<string, Script>()
  const started: string[] = []
  const stopped: string[] = []
  const log: string[] = []
  const stdin: { line: string; text: string }[] = []
  const running: FakeProcess[] = []

  function start(command: string, args: readonly string[], options: StartOptions = {}): ProcessHandle {
    const line = [command, ...args].join(" ")
    const script = scripts.get(line)
    if (!script) {
      throw new Error(`the fake runner has no script for "${line}"`)
    }
    started.push(line)
    log.push(`start ${line}`)
    if (options.stdin !== undefined) {
      stdin.push({ line, text: options.stdin })
    }
    let resolve: (exit: ProcessExit) => void = () => {}
    const exited = new Promise<ProcessExit>((settle) => (resolve = settle))
    const fake: FakeProcess = {
      line,
      handle: {
        command,
        args,
        exited,
        stop: () => {
          if (running.includes(fake)) {
            stopped.push(line)
            log.push(`stop ${line}`)
            // As kubectl does on the SIGTERM a stop sends.
            fake.end({ code: 1, stderr: "", notFound: false, stopped: true })
          }
        },
      },
      print: (stdout) => options.onStdout?.(stdout),
      end: (exit) => {
        const at = running.indexOf(fake)
        if (at >= 0) {
          running.splice(at, 1)
          resolve(exit)
        }
      },
    }
    running.push(fake)
    // A real process answers after `start` returns, never inside it.
    queueMicrotask(() => {
      if (script.kind === "returns") {
        fake.print(script.stdout)
        fake.end({ code: 0, stderr: "", notFound: false, stopped: false })
      } else if (script.kind === "fails") {
        fake.end({ code: script.code, stderr: script.stderr, notFound: false, stopped: false })
      } else if (script.kind === "missing") {
        fake.end({ code: null, stderr: "", notFound: true, stopped: false })
      }
    })
    return fake.handle
  }

  /** The newest running process of a command line, which its cue drives. */
  function newest(line: string): FakeProcess {
    for (let at = running.length - 1; at >= 0; at--) {
      const fake = running[at]
      if (fake && fake.line === line) {
        return fake
      }
    }
    throw new Error(`the fake runner has no running process for "${line}"`)
  }

  return {
    start,
    running: () => running.map((fake) => fake.handle),
    stopAll: () => {
      for (const fake of [...running]) {
        fake.handle.stop()
      }
    },
    on: (line) => ({
      returns: (stdout) => {
        scripts.set(line, { kind: "returns", stdout })
      },
      fails: (stderr, code) => {
        scripts.set(line, { kind: "fails", stderr, code })
      },
      hangs: () => {
        scripts.set(line, { kind: "hangs" })
      },
      cue: () => {
        scripts.set(line, { kind: "cue" })
        return {
          print: (stdout) => newest(line).print(stdout),
          end: () => newest(line).end({ code: 0, stderr: "", notFound: false, stopped: false }),
          fail: (stderr, code) => newest(line).end({ code, stderr, notFound: false, stopped: false }),
          kill: () => newest(line).end({ code: null, stderr: "", notFound: false, stopped: false }),
        }
      },
      missing: () => {
        scripts.set(line, { kind: "missing" })
      },
    }),
    started,
    stopped,
    log,
    stdin,
  }
}
