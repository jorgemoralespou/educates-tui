import type { ProcessExit, ProcessHandle, ProcessRunner } from "../runner/process-runner.ts"
import type { Store, WatchState } from "../store/store.ts"
import { createDocumentSplitter } from "./json-documents.ts"
import { type EducatesKind, parseEventChange, parseEventList, parseList, parseWatchEvent } from "./kube.ts"

/** The resources the sources watch, named fully qualified, and the kind each holds. */
export const RESOURCES: readonly { kind: EducatesKind; resource: string }[] = [
  { kind: "TrainingPortal", resource: "trainingportals.training.educates.dev" },
  { kind: "WorkshopEnvironment", resource: "workshopenvironments.training.educates.dev" },
  { kind: "WorkshopSession", resource: "workshopsessions.training.educates.dev" },
  { kind: "WorkshopAllocation", resource: "workshopallocations.training.educates.dev" },
  { kind: "Workshop", resource: "workshops.training.educates.dev" },
  // A context has an Educates 4 install when this resource type exists.
  { kind: "EducatesClusterConfig", resource: "educatesclusterconfigs.config.educates.dev" },
  { kind: "SecretsManager", resource: "secretsmanagers.platform.educates.dev" },
  { kind: "SessionManager", resource: "sessionmanagers.platform.educates.dev" },
  { kind: "LookupService", resource: "lookupservices.platform.educates.dev" },
]

/** What kubectl's `get` names for the Warning Events of every namespace. */
export const WARNING_EVENTS: readonly string[] = ["events", "--all-namespaces", "--field-selector", "type=Warning"]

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
  /**
   * Moves to the context `context`: stops every list and watch on the one in view, resets the
   * store for `context`, and then starts them all again there.
   */
  switchTo(context: string): void
}

/** What a kept watch does with what kubectl prints, and where it says how it stands. */
export interface WatchSink {
  /** Takes the list printed before each watch starts, when it is one JSON document. */
  list(document: string): void
  /** Takes each JSON document the watch prints. */
  event(document: string): void
  /** Takes the watch's state each time it changes. */
  state(state: WatchState): void
}

/** The watches kept on one context, which stop together. */
export interface Watches {
  /**
   * Lists, then watches, what kubectl's `args` name after `get`, such as
   * `["pods", "-n", "educates"]`, and keeps it watched until `stop`.
   */
  keep(args: readonly string[], sink: WatchSink): void
  /** Stops every list and watch, and starts no more. */
  stop(): void
}

/**
 * kubectl's error, on one line: the last line of its stderr, where it says what went wrong after
 * the lines it logs as it retries.
 */
function lastErrorLine(exit: ProcessExit) {
  if (exit.notFound) {
    return "kubectl is not on the PATH"
  }
  const lines = exit.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  const ended = exit.code === null ? "kubectl was killed by a signal" : `kubectl exited with code ${exit.code}`
  return lines[lines.length - 1] ?? ended
}

/**
 * Keeps watches on `context`: a watch that fails tries again after a backoff, one that kubectl
 * ends cleanly starts over at once, and a resource type the server doesn't have is tried again
 * every 30 seconds.
 */
export function createWatches(runner: ProcessRunner, context: string): Watches {
  const handles = new Set<ProcessHandle>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let stopped = false

  function kubectl(args: readonly string[], onStdout: (chunk: string) => void) {
    // What kubectl still prints once it is stopped is not taken in.
    const handle = runner.start("kubectl", ["--context", context, ...args], {
      onStdout: (chunk) => {
        if (!stopped) {
          onStdout(chunk)
        }
      },
    })
    handles.add(handle)
    void handle.exited.then(() => handles.delete(handle))
    return handle
  }

  function keep(args: readonly string[], sink: WatchSink) {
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
        sink.state({ state: "not-installed" })
        retry(LONGEST_RETRY)
        return
      }
      failures++
      const wait = Math.min(FIRST_RETRY * 2 ** (failures - 1), LONGEST_RETRY)
      sink.state({ state: "retrying", error: lastErrorLine(exit), nextAttempt: Date.now() + wait })
      retry(wait)
    }

    /** Lists, then watches until the watch ends. */
    async function attempt() {
      const documents: string[] = []
      const listed = createDocumentSplitter((document) => documents.push(document))
      const list = await kubectl(["get", ...args, "-o", "json"], (chunk) => listed.push(chunk)).exited
      if (stopped || list.stopped) {
        return
      }
      if (list.code !== 0) {
        failed(list)
        return
      }
      if (documents.length === 1) {
        sink.list(documents[0] ?? "")
      }
      const events = createDocumentSplitter((document) => sink.event(document))
      const up = Date.now()
      const watching = kubectl(["get", ...args, "--watch", "--output-watch-events", "-o", "json"], (chunk) =>
        events.push(chunk),
      )
      sink.state({ state: "live" })
      const exit = await watching.exited
      if (stopped || exit.stopped) {
        return
      }
      if (Date.now() - up >= STEADY) {
        failures = 0
      }
      if (exit.code === 0) {
        // kubectl ended the watch, as when the server closes it: start over with a fresh list.
        void attempt()
        return
      }
      failed(exit)
    }

    sink.state({ state: "starting" })
    void attempt()
  }

  return {
    keep,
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

/** Lists, then watches, the Warning Events of every namespace into the store, and keeps them watched. */
function keepWarnings(watches: Watches, store: Store) {
  watches.keep(WARNING_EVENTS, {
    list: (document) => {
      const events = parseEventList(document)
      if (events) {
        store.applyWarningList(events)
      }
    },
    event: (document) => {
      const change = parseEventChange(document)
      if (change) {
        store.applyWarningChange(change)
      }
    },
    state: (state) => store.applyWatchState("Event", state),
  })
}

/**
 * Lists, then watches, each resource on `options.context`, into the store, and keeps each
 * watched. Once every resource's first list is in, the Warning Events are watched too: the store
 * keeps those about what the lists hold.
 */
function watchContext(options: SourcesOptions): Watches {
  const { runner, context, store } = options
  const watches = createWatches(runner, context)
  const listed = new Set<EducatesKind>()
  for (const { kind, resource } of RESOURCES) {
    watches.keep([resource], {
      list: (document) => {
        const objects = parseList(document)
        if (!objects) {
          return
        }
        store.applyList(kind, objects)
        if (!listed.has(kind)) {
          listed.add(kind)
          if (listed.size === RESOURCES.length) {
            keepWarnings(watches, store)
          }
        }
      },
      event: (document) => {
        const event = parseWatchEvent(document)
        if (event) {
          store.applyEvent(kind, event)
        }
      },
      state: (state) => store.applyWatchState(kind, state),
    })
  }
  return watches
}

/** Lists, then watches, each resource on the context in view, into the store, and keeps each watched. */
export function startSources(options: SourcesOptions): Sources {
  const { runner, store } = options
  let watches = watchContext(options)
  return {
    stop: () => watches.stop(),
    switchTo: (context) => {
      watches.stop()
      store.reset(context)
      watches = watchContext({ runner, context, store })
    },
  }
}
