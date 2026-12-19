#!/usr/bin/env node
/**
 * Records kubectl output from a live cluster as test fixtures, for the fake process runner to
 * replay. It runs only `kubectl get` and `kubectl config` reads, refuses any command that names
 * Secrets, and redacts the values of password, token and client-secret keys.
 *
 * A capture lists every resource, watches them until Ctrl-C, SIGTERM or the duration ends, then
 * lists them again. It writes, under test/fixtures/<scenario>/:
 *
 * - one `<id>.out` per command, holding its stdout as kubectl printed it;
 * - `manifest.json`, naming each command's arguments (without `--context`), its output file and
 *   how it ended;
 * - `timeline.jsonl`, one line per JSON document a watch printed, in the order they arrived, with
 *   the milliseconds since the capture started.
 *
 * Usage:
 *   node scripts/capture-fixtures.ts --context <name> --scenario <name>
 *     [--duration <seconds>] [--pods <namespace>[:<label selector>]]...
 *     [--only <resource>]... [--server <url>] [--no-events] [--follow-sessions]
 *     [--note <text>]
 *
 * --follow-sessions also watches the pods of each WorkshopSession that appears: those in its
 * session namespace, and its workshop pod in the environment namespace. --note records in the
 * manifest how a scenario was made, such as a hand edit.
 */

import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** The Educates resources the app watches, named fully qualified. */
const EDUCATES_RESOURCES = [
  "trainingportals.training.educates.dev",
  "workshops.training.educates.dev",
  "workshopenvironments.training.educates.dev",
  "workshopsessions.training.educates.dev",
  "workshopallocations.training.educates.dev",
  "educatesclusterconfigs.config.educates.dev",
  "secretsmanagers.platform.educates.dev",
  "sessionmanagers.platform.educates.dev",
  "lookupservices.platform.educates.dev",
]

const WARNING_EVENTS = ["events", "--all-namespaces", "--field-selector", "type=Warning"]

const LIST = ["-o", "json"]
const WATCH = ["--watch", "--output-watch-events", "-o", "json"]

interface Options {
  context: string
  scenario: string
  durationSeconds: number | undefined
  pods: { namespace: string; selector: string | undefined }[]
  only: string[]
  server: string | undefined
  events: boolean
  followSessions: boolean
  note: string | undefined
}

interface Recorded {
  id: string
  call: "config" | "list-before" | "watch" | "list-after"
  args: string[]
  stdout: string
  exit: { code: number | null; signal: string | null; stderr: string }
  /** True for a watch the capture itself stopped, so its exit is not a real failure. */
  endedByCapture: boolean
}

interface TimelineEntry {
  at: number
  id: string
  doc: number
}

function usage(message: string): never {
  process.stderr.write(
    `capture-fixtures: ${message}\n` +
      "Usage: node scripts/capture-fixtures.ts --context <name> --scenario <name> " +
      "[--duration <seconds>] [--pods <namespace>[:<selector>]]... [--only <resource>]... " +
      "[--server <url>] [--no-events] [--follow-sessions] [--note <text>]\n",
  )
  process.exit(2)
}

function parse(argv: readonly string[]): Options {
  const options: Options = {
    context: "",
    scenario: "",
    durationSeconds: undefined,
    pods: [],
    only: [],
    server: undefined,
    events: true,
    followSessions: false,
    note: undefined,
  }
  for (let at = 0; at < argv.length; at++) {
    const flag = argv[at]
    const value = () => argv[++at] ?? usage(`${flag} takes a value.`)
    if (flag === "--context") {
      options.context = value()
    } else if (flag === "--scenario") {
      options.scenario = value()
    } else if (flag === "--duration") {
      options.durationSeconds = Number(value())
    } else if (flag === "--pods") {
      const [namespace = "", selector] = value().split(":", 2)
      options.pods.push({ namespace, selector })
    } else if (flag === "--only") {
      options.only.push(value())
    } else if (flag === "--server") {
      options.server = value()
    } else if (flag === "--no-events") {
      options.events = false
    } else if (flag === "--follow-sessions") {
      options.followSessions = true
    } else if (flag === "--note") {
      options.note = value()
    } else {
      usage(`unknown argument "${flag}".`)
    }
  }
  if (!options.context) usage("--context is required.")
  if (!/^[a-z0-9][a-z0-9-]*$/.test(options.scenario)) usage("--scenario takes a name in kebab-case.")
  return options
}

/** Refuses anything but reads, and anything that names Secrets. */
function assertReadOnly(args: readonly string[]) {
  const readOnly =
    args[0] === "get" || (args[0] === "config" && ["get-contexts", "current-context"].includes(args[1] ?? ""))
  if (!readOnly || args.some((arg) => /^secrets?(\.|$)/i.test(arg))) {
    throw new Error(`refusing to run kubectl ${args.join(" ")}`)
  }
}

/** Counts the complete top-level JSON documents in kubectl's output as it arrives. */
function documentCounter() {
  let depth = 0
  let inString = false
  let escaped = false
  let count = 0
  return (chunk: string): number => {
    for (const char of chunk) {
      if (inString) {
        if (escaped) escaped = false
        else if (char === "\\") escaped = true
        else if (char === '"') inString = false
      } else if (char === '"') {
        inString = true
      } else if (char === "{" || char === "[") {
        depth++
      } else if (char === "}" || char === "]") {
        depth--
        if (depth === 0) count++
      }
    }
    return count
  }
}

const SECRET_KEYS = "password|token|client[-_]?secret|clientSecret"

/** Replaces the values of secret-looking keys, plain and inside escaped JSON strings. */
function redact(text: string): string {
  const plain = new RegExp(`("(?:${SECRET_KEYS})"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi")
  const escaped = new RegExp(`(\\\\"(?:${SECRET_KEYS})\\\\"\\s*:\\s*)\\\\"(?:(?!\\\\").)*\\\\"`, "gi")
  return text.replace(plain, '$1"REDACTED"').replace(escaped, '$1\\"REDACTED\\"')
}

function main() {
  const options = parse(process.argv.slice(2))
  const root = join(dirname(fileURLToPath(import.meta.url)), "..")
  const out = join(root, "test", "fixtures", options.scenario)
  mkdirSync(out, { recursive: true })

  const started = Date.now()
  const recorded: Recorded[] = []
  const timeline: TimelineEntry[] = []
  const children = new Set<ReturnType<typeof spawn>>()
  let stopping = false

  /** Runs one kubectl read and records it; `onLine` sees each complete line of a watch's stdout. */
  function run(
    id: string,
    call: Recorded["call"],
    args: string[],
    watch: boolean,
    onLine?: (line: string) => void,
  ): Promise<void> {
    assertReadOnly(args)
    const global = args[0] === "config" ? [] : [`--context=${options.context}`]
    const server = options.server && args[0] !== "config" ? [`--server=${options.server}`] : []
    const child = spawn("kubectl", [...global, ...server, ...args], { stdio: ["ignore", "pipe", "pipe"] })
    children.add(child)
    let stdout = ""
    let stderr = ""
    let pending = ""
    let documents = 0
    const count = documentCounter()
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
      if (watch) {
        const now = count(chunk)
        for (; documents < now; documents++) {
          timeline.push({ at: Date.now() - started, id, doc: documents })
        }
        pending += chunk
        const lines = pending.split("\n")
        pending = lines.pop() ?? ""
        for (const line of lines) onLine?.(line)
      }
    })
    child.stderr.on("data", (chunk: string) => (stderr += chunk))
    return new Promise((resolve) => {
      child.on("close", (code, signal) => {
        children.delete(child)
        const file = `${id}.out`
        writeFileSync(join(out, file), redact(stdout))
        recorded.push({
          id,
          call,
          args,
          stdout: file,
          exit: { code, signal, stderr: redact(stderr) },
          endedByCapture: watch && stopping,
        })
        resolve()
      })
    })
  }

  interface Read {
    id: string
    args: string[]
  }

  function podsRead(namespace: string, selector: string | undefined): Read {
    const label = selector ? ["-l", selector] : []
    return {
      id: `pods.${namespace}${selector ? `.${selector.replace(/[^a-z0-9.-]+/gi, "_")}` : ""}`,
      args: ["get", "pods", "-n", namespace, ...label],
    }
  }

  const resources = options.only.length > 0 ? options.only : EDUCATES_RESOURCES
  const reads: Read[] = resources.map((resource) => ({
    id: resource.split(".")[0] ?? resource,
    args: ["get", resource],
  }))
  if (options.events && options.only.length === 0) {
    reads.push({ id: "warning-events", args: ["get", ...WARNING_EVENTS] })
  }
  for (const { namespace, selector } of options.pods) {
    reads.push(podsRead(namespace, selector))
  }

  const watches: Promise<void>[] = []
  let markStopped: () => void = () => {}
  const stopped = new Promise<void>((resolve) => (markStopped = resolve))

  /** Lists a read, then watches it until the capture stops. */
  async function follow(read: Read) {
    await run(`list-before.${read.id}`, "list-before", [...read.args, ...LIST], false)
    if (stopping) return
    watches.push(run(`watch.${read.id}`, "watch", [...read.args, ...WATCH], true, followSessions(read)))
  }

  const followed = new Set<string>()

  /** With --follow-sessions, starts the pod reads of each WorkshopSession the watch reports. */
  function followSessions(read: Read): ((line: string) => void) | undefined {
    if (!options.followSessions || read.id !== "workshopsessions") return undefined
    return (line) => {
      let event: { type?: string; object?: { metadata?: { name?: string }; spec?: Record<string, any> } }
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      const name = event.object?.metadata?.name
      const environment = event.object?.spec?.environment?.name
      const sessionId = event.object?.spec?.session?.id
      if (event.type !== "ADDED" || !name || !environment || !sessionId || followed.has(name) || stopping) return
      followed.add(name)
      process.stderr.write(`capture-fixtures: following the pods of session ${name}\n`)
      const more = [
        podsRead(`${environment}-${sessionId}`, undefined),
        podsRead(environment, `training.educates.dev/session.name=${name}`),
      ]
      reads.push(...more)
      for (const extra of more) void follow(extra)
    }
  }

  async function capture() {
    await run("config.get-contexts", "config", ["config", "get-contexts", "-o", "name"], false)
    await run("config.current-context", "config", ["config", "current-context"], false)
    await Promise.all(reads.map((read) => follow(read)))
    process.stderr.write(
      `capture-fixtures: watching ${reads.length} resources on ${options.context}` +
        (options.durationSeconds ? ` for ${options.durationSeconds}s` : "") +
        "; Ctrl-C ends the capture.\n",
    )
    const stop = () => {
      stopping = true
      for (const child of children) child.kill("SIGTERM")
      markStopped()
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
    const timer = options.durationSeconds ? setTimeout(stop, options.durationSeconds * 1000) : undefined
    await Promise.race([stopped, Promise.all([...watches])])
    if (timer) clearTimeout(timer)
    stop()
    while (watches.length > 0) await watches.shift()

    await Promise.all(reads.map(({ id, args }) => run(`list-after.${id}`, "list-after", [...args, ...LIST], false)))

    recorded.sort((a, b) => a.id.localeCompare(b.id))
    timeline.sort((a, b) => a.at - b.at)
    const manifest = {
      scenario: options.scenario,
      context: options.context,
      recordedAt: new Date(started).toISOString(),
      ...(options.note ? { note: options.note } : {}),
      commands: recorded,
    }
    writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
    writeFileSync(join(out, "timeline.jsonl"), timeline.map((entry) => JSON.stringify(entry)).join("\n") + "\n")
    process.stderr.write(`capture-fixtures: wrote ${recorded.length} commands to ${out}\n`)
  }

  capture().catch((error: unknown) => {
    for (const child of children) child.kill("SIGTERM")
    process.stderr.write(`capture-fixtures: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}

main()
