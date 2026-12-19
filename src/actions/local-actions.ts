import type { ProcessRunner } from "../runner/process-runner.ts"

export interface LocalActionsOptions {
  runner: ProcessRunner
  /** The operating system, as `process.platform` names it: it picks the commands. */
  platform: string
}

/**
 * The app's actions on this machine: copying a value to the clipboard through the platform's
 * command, which the process runner starts. Each resolves to the short message the help line
 * shows.
 */
export interface LocalActions {
  /** Copies `value`, which goes to the clipboard command's stdin; `what` names it in the message. */
  copy(value: string, what: string): Promise<string>
}

/** A command line: the command and its arguments. */
type CommandLine = readonly [string, ...string[]]

/** The clipboard commands, by platform, in the order they are tried: the first on the PATH copies. */
const CLIPBOARD = new Map<string, readonly CommandLine[]>([
  ["darwin", [["pbcopy"]]],
  ["linux", [["wl-copy"], ["xclip", "-selection", "clipboard"]]],
])

const NO_CLIPBOARD = "Copying is not available: no clipboard command is on the PATH."

/** How a process ended, for a message: its exit code, or the signal that stopped it. */
function ended(code: number | null) {
  return code === null ? "was stopped" : `exited with ${code}`
}

export function createLocalActions(options: LocalActionsOptions): LocalActions {
  const clipboard = CLIPBOARD.get(options.platform) ?? []

  /**
   * Writes `value` to the stdin of the first clipboard command on the PATH. It says why it didn't
   * copy, or null when it did; what it says never holds the value.
   */
  async function toClipboard(value: string): Promise<string | null> {
    for (const [command, ...args] of clipboard) {
      const exit = await options.runner.start(command, args, { stdin: value }).exited
      if (exit.notFound) {
        continue
      }
      return exit.code === 0 ? null : `Couldn't copy: ${command} ${ended(exit.code)}.`
    }
    return NO_CLIPBOARD
  }

  return {
    copy: async (value, what) => (await toClipboard(value)) ?? `Copied ${what}.`,
  }
}
