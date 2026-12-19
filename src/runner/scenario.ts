import { readFileSync } from "node:fs"
import type { Cue, FakeRunner } from "./fake-runner.ts"

/** One command of a recorded scenario, as `test/fixtures/<scenario>/manifest.json` names it. */
interface RecordedCommand {
  id: string
  call: "config" | "list-before" | "list-after" | "watch"
  /** kubectl's arguments, without `--context`. */
  args: string[]
  /** The file holding its stdout. */
  stdout: string
  exit: { code: number | null; signal: string | null; stderr: string }
  /** True for a watch the capture stopped itself: it was still running. */
  endedByCapture: boolean
}

interface Manifest {
  scenario: string
  context: string
  note: string
  commands: RecordedCommand[]
}

/** One watch document of a recording, in the order the capture saw it arrive. */
export interface RecordedDocument {
  /** The watch's command id, such as `watch.workshopsessions`. */
  watch: string
  /** The document as kubectl printed it: one line of JSON. */
  text: string
  /** The document, parsed. */
  value: WatchDocument
}

/** What a watch document holds, typed loosely for tests that read or copy one. */
export interface WatchDocument {
  type: string
  object: {
    kind: string
    metadata: { name: string; [field: string]: unknown }
    spec?: Record<string, unknown>
    status?: { educates?: Record<string, unknown>; [field: string]: unknown }
    [field: string]: unknown
  }
}

/** A recorded scenario, scripted on a fake runner. */
export interface Scenario {
  /** The context the scenario was recorded on. */
  readonly context: string
  /** Every watch document of the recording, in arrival order. */
  readonly documents: readonly RecordedDocument[]
  /** The command line the app runs for a recorded kubectl call, with `--context` in it. */
  line(args: readonly string[]): string
  /**
   * Releases the next `count` recorded watch documents, or all that are left, each to its
   * watch. A document of a watch the app isn't running is dropped.
   */
  release(count?: number): void
  /** Releases recorded documents up to and including the first that `last` accepts. */
  releaseThrough(last: (document: RecordedDocument) => boolean): void
  /** Prints a document on a running watch, as one line of JSON: for hand-made documents. */
  print(watch: string, document: WatchDocument): void
  /** The cue of a recorded watch, to print raw text on it or end it. */
  cue(watch: string): Cue
}

const FIXTURES = new URL("../../test/fixtures/", import.meta.url)

/** The command line the app runs for kubectl `args` on `context`. */
export function kubectlLine(context: string, args: readonly string[]) {
  const global = args[0] === "config" ? [] : ["--context", context]
  return ["kubectl", ...global, ...args].join(" ")
}

function readManifest(folder: URL) {
  return JSON.parse(readFileSync(new URL("manifest.json", folder), "utf8")) as Manifest
}

/**
 * How a command of a recorded scenario failed by itself: its stderr and exit code, to script on
 * another command line.
 */
export function recordedFailure(name: string, id: string): { stderr: string; code: number } {
  const command = readManifest(new URL(`${name}/`, FIXTURES)).commands.find((candidate) => candidate.id === id)
  if (!command || command.exit.code === 0 || command.endedByCapture) {
    throw new Error(`${name}: ${id} is not a recorded failure`)
  }
  return { stderr: command.exit.stderr, code: command.exit.code ?? 1 }
}

/**
 * kubectl's failure for a resource type the server doesn't have, naming `resource`, such as
 * `educatesclusterconfigs.config.educates.dev`: the `no-educates-install` recording, which asked
 * for a group that doesn't exist, with that group's name changed.
 */
export function notInstalled(resource: string): { stderr: string; code: number } {
  const recorded = recordedFailure("no-educates-install", "list-before.educatesclusterconfigs")
  const asked = '"educatesclusterconfigs" in group "config.educates-missing.dev"'
  if (!recorded.stderr.includes(asked)) {
    throw new Error(`no-educates-install: its error doesn't name ${asked}`)
  }
  const [plural, ...group] = resource.split(".")
  return { ...recorded, stderr: recorded.stderr.replace(asked, `"${plural}" in group "${group.join(".")}"`) }
}

/** Waits until the work every settled process and promise has queued is done. */
export async function flush() {
  for (let turn = 0; turn < 3; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/**
 * Scripts a fake runner with a scenario recorded under `test/fixtures/<name>`: the config calls
 * and the lists return what they printed before the watches started, a failed command fails the
 * same way, and the watches the capture ended answer on cue, through `release` and `print`. The
 * command lines name the context it was recorded on, or `context` when one is given, which plays
 * the recording as another context's.
 */
export function playScenario(runner: FakeRunner, name: string, context?: string): Scenario {
  const folder = new URL(`${name}/`, FIXTURES)
  const recorded = readManifest(folder)
  const manifest = { ...recorded, context: context ?? recorded.context }
  const read = (command: RecordedCommand) => readFileSync(new URL(command.stdout, folder), "utf8")
  const lines = new Map<string, string>()
  const cues = new Map<string, Cue>()
  const outputs = new Map<string, string[]>()

  for (const command of manifest.commands) {
    if (command.call === "list-after") {
      // The same command line as the list before: a reconnect's list is scripted by its test.
      continue
    }
    const line = kubectlLine(manifest.context, command.args)
    lines.set(command.id, line)
    const script = runner.on(line)
    if (command.exit.code !== 0 && !command.endedByCapture) {
      script.fails(command.exit.stderr, command.exit.code ?? 1)
    } else if (command.call === "watch") {
      cues.set(command.id, script.cue())
      outputs.set(command.id, read(command).split("\n").filter((text) => text.trim() !== ""))
    } else {
      script.returns(read(command))
    }
  }

  const timeline = readFileSync(new URL("timeline.jsonl", folder), "utf8")
    .split("\n")
    .filter((text) => text.trim() !== "")
    .map((text) => JSON.parse(text) as { at: number; id: string; doc: number })
  const documents: RecordedDocument[] = timeline.map(({ id, doc }) => {
    const text = outputs.get(id)?.[doc]
    if (text === undefined) {
      throw new Error(`${name}: the timeline names document ${doc} of ${id}, which isn't recorded`)
    }
    return { watch: id, text, value: JSON.parse(text) as WatchDocument }
  })
  let next = 0

  function isRunning(watch: string) {
    const line = lines.get(watch)
    return runner.running().some((handle) => [handle.command, ...handle.args].join(" ") === line)
  }

  function cueOf(watch: string) {
    const cue = cues.get(watch)
    if (!cue) {
      throw new Error(`${name}: no recorded watch ${watch}`)
    }
    return cue
  }

  function deliver(document: RecordedDocument) {
    if (isRunning(document.watch)) {
      cues.get(document.watch)?.print(`${document.text}\n`)
    }
  }

  return {
    context: manifest.context,
    documents,
    line: (args) => kubectlLine(manifest.context, args),
    release: (count = documents.length - next) => {
      const end = Math.min(documents.length, next + count)
      for (; next < end; next++) {
        const document = documents[next]
        if (document) {
          deliver(document)
        }
      }
    },
    releaseThrough: (last) => {
      const at = documents.findIndex((document, index) => index >= next && last(document))
      if (at < 0) {
        throw new Error(`${name}: no recorded document left matches`)
      }
      while (next <= at) {
        const document = documents[next++]
        if (document) {
          deliver(document)
        }
      }
    },
    print: (watch, document) => cueOf(watch).print(`${JSON.stringify(document)}\n`),
    cue: cueOf,
  }
}
