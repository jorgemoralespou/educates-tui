import type { ProcessExit, ProcessHandle, ProcessRunner } from "../runner/process-runner.ts"
import type { Store } from "../store/store.ts"
import { createDocumentSplitter } from "./json-documents.ts"
import { type Kind, parseList, parseWatchEvent } from "./kube.ts"

/** The resources the sources watch, named fully qualified, and the kind each holds. */
export const RESOURCES: readonly { kind: Kind; resource: string }[] = [
  { kind: "TrainingPortal", resource: "trainingportals.training.educates.dev" },
  { kind: "WorkshopEnvironment", resource: "workshopenvironments.training.educates.dev" },
  { kind: "WorkshopSession", resource: "workshopsessions.training.educates.dev" },
  { kind: "WorkshopAllocation", resource: "workshopallocations.training.educates.dev" },
  // A context has an Educates 4 install when this resource type exists.
  { kind: "EducatesClusterConfig", resource: "educatesclusterconfigs.config.educates.dev" },
]

/** The wait before the first retry of a failed watch, doubled for each failure after it. */
const FIRST_RETRY = 1000
/** The longest wait between retries, and the wait between tries at a resource not installed. */
const LONGEST_RETRY = 30_000
/** How long a watch has to stay up for the backoff to start over. */
const STEADY = 60_000

/** kubectl's error for a resource type the server doesn't have. */
const NOT_INSTALLED = "the server doesn't have a resource type"

export interface SourcesOptions {
  runner: ProcessRunner
  /** The kube context in view: every kubectl call names it. */
  context: string
  store: Store
}

export interface Sources {
  /** Stops every list and watch, and starts no more. */
  stop(): void
}

/** Whether a process ended because it was stopped, rather than by itself. */
function wasStopped(exit: ProcessExit) {
  return exit.code === null && !exit.notFound
}

/** kubectl's error, on one line: the last line of its stderr, where it says what went wrong. */
function errorOf(exit: ProcessExit) {
  if (exit.notFound) {
    return "kubectl is not on the PATH"
  }
  const lines = exit.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  return lines[lines.length - 1] ?? `kubectl exited with code ${exit.code}`
}

/**
 * Lists, then watches, each resource on the context in view, into the store, and keeps each
 * watched: a watch that fails tries again after a backoff, one that kubectl ends cleanly starts
 * over at once, and a resource type the server doesn't have is tried again every 30 seconds.
 */
export function startSources(options: SourcesOptions): Sources {
  const { runner, context, store } = options
  const handles = new Set<ProcessHandle>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let stopped = false

  function kubectl(args: readonly string[], onStdout?: (chunk: string) => void) {
    const handle = runner.start("kubectl", ["--context", context, ...args], { onStdout })
    handles.add(handle)
    void handle.exited.then(() => handles.delete(handle))
    return handle
  }

  function watch(kind: Kind, resource: string) {
    /** The failures since the backoff last started over. */
    let failures = 0

    /** Tries again after `wait` milliseconds. */
    function retry(wait: number) {
      const timer = setTimeout(() => {
        timers.delete(timer)
        void attempt()
      }, wait)
      timers.add(timer)
    }

    function failed(exit: ProcessExit) {
      if (exit.stderr.includes(NOT_INSTALLED)) {
        // An install that comes later shows up at the next try.
        store.applyWatchState(kind, { state: "not-installed" })
        retry(LONGEST_RETRY)
        return
      }
      failures++
      const wait = Math.min(FIRST_RETRY * 2 ** (failures - 1), LONGEST_RETRY)
      store.applyWatchState(kind, { state: "retrying", error: errorOf(exit), nextAttempt: Date.now() + wait })
      retry(wait)
    }

    /** Lists the resource, then watches it until the watch ends. */
    async function attempt() {
      const documents: string[] = []
      const listed = createDocumentSplitter((document) => documents.push(document))
      const list = await kubectl(["get", resource, "-o", "json"], (chunk) => listed.push(chunk)).exited
      if (stopped || wasStopped(list)) {
        return
      }
      if (list.code !== 0) {
        failed(list)
        return
      }
      const objects = documents.length === 1 ? parseList(documents[0] ?? "") : null
      if (objects) {
        store.applyList(kind, objects)
      }
      const events = createDocumentSplitter((document) => {
        const event = parseWatchEvent(document)
        if (event) {
          store.applyEvent(kind, event)
        }
      })
      const up = Date.now()
      const watching = kubectl(["get", resource, "--watch", "--output-watch-events", "-o", "json"], (chunk) =>
        events.push(chunk),
      )
      store.applyWatchState(kind, { state: "live" })
      const exit = await watching.exited
      if (stopped || wasStopped(exit)) {
        return
      }
      if (exit.code === 0) {
        // kubectl ended the watch, as when the server closes it: start over with a fresh list.
        void attempt()
        return
      }
      if (Date.now() - up >= STEADY) {
        failures = 0
      }
      failed(exit)
    }

    store.applyWatchState(kind, { state: "starting" })
    void attempt()
  }

  for (const { kind, resource } of RESOURCES) {
    watch(kind, resource)
  }

  return {
    stop: () => {
      stopped = true
      for (const timer of timers) {
        clearTimeout(timer)
      }
      timers.clear()
      for (const handle of [...handles]) {
        handle.stop()
      }
    },
  }
}
