import type { ProcessRunner } from "../runner/process-runner.ts"
import type { WatchState } from "../store/store.ts"
import { type ContainerStatus, type Pod, parsePodEvent, parsePodList } from "./kube.ts"
import { createWatches } from "./sources.ts"

/** The pods of one namespace, or those of them a label selector picks. */
export interface PodScope {
  namespace: string
  /** A label selector, as kubectl's `-l` takes it. */
  selector?: string
}

/** What the Pods tab shows of one pod. */
export interface PodSummary {
  namespace: string
  name: string
  phase: string | undefined
  /** Its containers that are ready, and all its containers, as kubectl's READY column counts them. */
  ready: number
  containers: number
  /** Its containers' restarts, init containers' included. */
  restarts: number
  /** When it was created: its `metadata.creationTimestamp`. */
  created: string | undefined
  /** The reasons its containers are waiting, init containers' first, each once. */
  waiting: string[]
}

export interface PodWatchOptions {
  runner: ProcessRunner
  /** The kube context in view: every kubectl call names it. */
  context: string
  scopes: readonly PodScope[]
  /** Called after each change to the pods or to the state of a watch. */
  onChange: () => void
}

/** The pods of some scopes, watched until stopped. */
export interface PodWatch {
  /** The pods, scope by scope in the order given, each scope's by name. */
  pods(): PodSummary[]
  /** Whether every scope's pods have been listed. */
  listed(): boolean
  /** kubectl's error, on one line, while a scope's watch is retrying after it. */
  error(): string | undefined
  /** Stops every list and watch, and starts no more. */
  stop(): void
}

/** kubectl's arguments after `get` for the pods of a scope. */
function argsOf(scope: PodScope) {
  return ["pods", "-n", scope.namespace, ...(scope.selector === undefined ? [] : ["-l", scope.selector])]
}

function summaryOf(pod: Pod, namespace: string): PodSummary {
  const statuses: ContainerStatus[] = pod.status?.containerStatuses ?? []
  const all = [...(pod.status?.initContainerStatuses ?? []), ...statuses]
  const waiting: string[] = []
  for (const status of all) {
    const reason = status.state?.waiting?.reason
    if (reason !== undefined && !waiting.includes(reason)) {
      waiting.push(reason)
    }
  }
  return {
    namespace: pod.metadata?.namespace ?? namespace,
    name: pod.metadata?.name ?? "",
    phase: pod.status?.phase,
    ready: statuses.filter((status) => status.ready === true).length,
    containers: pod.spec?.containers?.length ?? statuses.length,
    restarts: all.reduce((total, status) => total + (status.restartCount ?? 0), 0),
    created: pod.metadata?.creationTimestamp,
    waiting,
  }
}

/**
 * Lists, then watches, the pods of each scope, through the same loop as the sources' other
 * watches, so a failed pod watch tries again after a backoff.
 */
export function watchPods(options: PodWatchOptions): PodWatch {
  const { scopes, onChange } = options
  const watches = createWatches(options.runner, options.context)
  const held = scopes.map(() => new Map<string, Pod>())
  const listed = scopes.map(() => false)
  const states: WatchState[] = scopes.map(() => ({ state: "starting" }))

  scopes.forEach((scope, at) => {
    const pods = held[at] ?? new Map<string, Pod>()
    watches.keep(argsOf(scope), {
      list: (document) => {
        const items = parsePodList(document)
        if (!items) {
          return
        }
        pods.clear()
        for (const pod of items) {
          pods.set(pod.metadata?.name ?? "", pod)
        }
        listed[at] = true
        onChange()
      },
      event: (document) => {
        const event = parsePodEvent(document)
        if (!event) {
          return
        }
        const name = event.object.metadata?.name ?? ""
        if (event.type === "DELETED") {
          pods.delete(name)
        } else {
          pods.set(name, event.object)
        }
        onChange()
      },
      state: (state) => {
        states[at] = state
        // A watch starts while the tab is drawn, with nothing new to draw.
        if (state.state !== "starting") {
          onChange()
        }
      },
    })
  })

  return {
    pods: () =>
      scopes.flatMap((scope, at) =>
        [...(held[at]?.values() ?? [])]
          .map((pod) => summaryOf(pod, scope.namespace))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      ),
    listed: () => listed.every((done) => done),
    error: () => {
      for (const state of states) {
        if (state.state === "retrying") {
          return state.error
        }
      }
      return undefined
    },
    stop: () => watches.stop(),
  }
}
