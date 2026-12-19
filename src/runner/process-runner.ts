/**
 * The seam every subprocess the app runs starts through: `kubectl` watches and one-shot calls, and
 * the clipboard and open-URL commands. The app talks only to a `ProcessRunner`, so tests swap in
 * the fake runner. The fixture capture script, a developer tool outside the app, runs kubectl
 * itself.
 */

/** How a process ended. */
export interface ProcessExit {
  /** The exit code, or null when a signal ended the process. */
  code: number | null
  /** Everything the process wrote to stderr. */
  stderr: string
  /** True when the command isn't on the PATH, so no process started. */
  notFound: boolean
  /**
   * True when the runner stopped the process, through its handle's `stop` or `stopAll`. Its code
   * is then what the command gives on SIGTERM: null for most, 1 for kubectl.
   */
  stopped: boolean
}

export interface StartOptions {
  /** Text written to the process's stdin, which is then closed. */
  stdin?: string
  /** Called with each piece of stdout as it arrives. */
  onStdout?: (chunk: string) => void
  /**
   * Leaves the process's stdout and stderr unread, so that a child it leaves running, as the
   * Linux clipboard commands do to serve the clipboard, doesn't keep the handle from ending. Its
   * exit then reports no stderr.
   */
  ignoreOutput?: boolean
}

/** A process the runner started. */
export interface ProcessHandle {
  readonly command: string
  readonly args: readonly string[]
  /** Settles once the process has ended and all its output has arrived. */
  readonly exited: Promise<ProcessExit>
  /** Stops the process. Does nothing once it has ended. */
  stop(): void
}

export interface ProcessRunner {
  start(command: string, args: readonly string[], options?: StartOptions): ProcessHandle
  /** The handles started that haven't ended, oldest first. */
  running(): readonly ProcessHandle[]
  /** Stops every handle that hasn't ended. */
  stopAll(): void
}

/** Runs a one-shot command to its end and collects its stdout. */
export async function runToEnd(
  runner: ProcessRunner,
  command: string,
  args: readonly string[],
): Promise<ProcessExit & { stdout: string }> {
  let stdout = ""
  const exit = await runner.start(command, args, { onStdout: (chunk) => (stdout += chunk) }).exited
  return { ...exit, stdout }
}
