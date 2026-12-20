import { type ProcessRunner, runToEnd } from "../runner/process-runner.ts"
import type { EducatesKind } from "../sources/kube.ts"
import { RESOURCES } from "../sources/sources.ts"
import { type Revealed, secretsAt } from "../store/inline-secrets.ts"

/** The Secret that holds a portal's admin credentials. */
export interface AdminSecret {
  /** The portal's name. */
  portal: string
  /** The portal's namespace, which the Secret is in. */
  namespace: string
  /** The Secret's name. */
  name: string
}

export interface LocalActionsOptions {
  runner: ProcessRunner
  /** The kube context in view, which the Secret is read from. */
  context: string
  /** The operating system, as `process.platform` names it: it picks the commands. */
  platform: string
}

/**
 * The app's actions on this machine: opening a URL in the browser and copying a value to the
 * clipboard, through the platform's commands, which the process runner starts. Each resolves to
 * the short message the help line shows.
 */
export interface LocalActions {
  /** Opens `url` in the browser. */
  open(url: string): Promise<string>
  /** Copies `value`, which goes to the clipboard command's stdin; `what` names it in the message. */
  copy(value: string, what: string): Promise<string>
  /**
   * Reads the portal's admin password from its Secret and copies it, keeping it no longer than
   * the copy takes. What it resolves to never holds the password.
   */
  copyAdminPassword(secret: AdminSecret): Promise<string>
  /**
   * Reads the object of `kind` named `name` from the cluster and gives the secrets it holds at
   * `paths`, which `x` reveals, keeping nothing else of it; null when it can't be read or holds
   * none of them.
   */
  readSecrets(kind: EducatesKind, name: string, paths: readonly (readonly string[])[]): Promise<Revealed[] | null>
}

/** The part of a Secret the copy reads. */
interface Secret {
  data?: { password?: string }
}

/** A command line: the command and its arguments. */
type CommandLine = readonly [string, ...string[]]

/** The clipboard commands, by platform, in the order they are tried: the first on the PATH copies. */
const CLIPBOARD = new Map<string, readonly CommandLine[]>([
  ["darwin", [["pbcopy"]]],
  ["linux", [["wl-copy"], ["xclip", "-selection", "clipboard"]]],
])

/** The command that opens a URL in the browser, by platform. */
const OPEN = new Map<string, string>([
  ["darwin", "open"],
  ["linux", "xdg-open"],
])

const NO_CLIPBOARD = "Copying is not available: no clipboard command is on the PATH."
const NO_OPEN = "Opening a URL is not available: no open-URL command is on the PATH."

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
      // wl-copy and xclip leave a child serving the clipboard, which holds the output it inherits.
      const exit = await options.runner.start(command, args, { stdin: value, ignoreOutput: true }).exited
      if (exit.notFound) {
        continue
      }
      return exit.code === 0 ? null : `Couldn't copy: ${command} ${ended(exit.code)}.`
    }
    return NO_CLIPBOARD
  }

  /**
   * The password `secret` holds, or null when it can't be read. Why is never said: kubectl's
   * output, and an error made from it, may hold the Secret.
   */
  async function readPassword(secret: AdminSecret): Promise<string | null> {
    const read = await runToEnd(options.runner, "kubectl", [
      "--context",
      options.context,
      "get",
      "secret",
      secret.name,
      "-n",
      secret.namespace,
      "-o",
      "json",
    ])
    // A read stopped by a context switch copies nothing, however far it got.
    if (read.code !== 0 || read.stopped) {
      return null
    }
    try {
      const encoded = (JSON.parse(read.stdout) as Secret).data?.password
      const password = encoded === undefined ? "" : Buffer.from(encoded, "base64").toString("utf8")
      return password === "" ? null : password
    } catch {
      return null
    }
  }

  /**
   * The object of `kind` named `name` as kubectl prints it now, or null when it can't be read.
   * Why is never said: kubectl's output, and an error made from it, may hold its secrets.
   */
  async function readObject(kind: EducatesKind, name: string): Promise<unknown> {
    const resource = RESOURCES.find((candidate) => candidate.kind === kind)?.resource
    if (resource === undefined) {
      return null
    }
    const read = await runToEnd(options.runner, "kubectl", ["--context", options.context, "get", resource, name, "-o", "json"])
    // A read stopped by a context switch shows nothing, however far it got.
    if (read.code !== 0 || read.stopped) {
      return null
    }
    try {
      const parsed: unknown = JSON.parse(read.stdout)
      return parsed
    } catch {
      return null
    }
  }

  return {
    open: async (url) => {
      const command = OPEN.get(options.platform)
      if (command === undefined) {
        return NO_OPEN
      }
      // The browser it starts may hold the output it inherits for as long as it runs.
      const exit = await options.runner.start(command, [url], { ignoreOutput: true }).exited
      if (exit.notFound) {
        return NO_OPEN
      }
      return exit.code === 0 ? `Opened ${url}.` : `Couldn't open ${url}: ${command} ${ended(exit.code)}.`
    },
    copy: async (value, what) => (await toClipboard(value)) ?? `Copied ${what}.`,
    copyAdminPassword: async (secret) => {
      const password = await readPassword(secret)
      if (password === null) {
        return `Couldn't read the admin password of ${secret.portal}.`
      }
      return (await toClipboard(password)) ?? `Copied the admin password of ${secret.portal}.`
    },
    readSecrets: async (kind, name, paths) => {
      const secrets = secretsAt(await readObject(kind, name), paths)
      return secrets.length > 0 ? secrets : null
    },
  }
}
