import type { ProcessHandle, ProcessRunner } from "../runner/process-runner.ts"
import type { Store } from "../store/store.ts"
import { createDocumentSplitter } from "./json-documents.ts"
import { type Kind, parseList, parseWatchEvent } from "./kube.ts"

/** The resources the sources watch, named fully qualified, and the kind each holds. */
const RESOURCES: readonly { kind: Kind; resource: string }[] = [
  { kind: "TrainingPortal", resource: "trainingportals.training.educates.dev" },
  { kind: "WorkshopEnvironment", resource: "workshopenvironments.training.educates.dev" },
  { kind: "WorkshopSession", resource: "workshopsessions.training.educates.dev" },
  { kind: "WorkshopAllocation", resource: "workshopallocations.training.educates.dev" },
]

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

/** Lists, then watches, each resource of the tree and the details on the context in view, into the store. */
export function startSources(options: SourcesOptions): Sources {
  const { runner, context } = options
  const handles: ProcessHandle[] = []
  let stopped = false

  function kubectl(args: readonly string[], onStdout?: (chunk: string) => void) {
    const handle = runner.start("kubectl", ["--context", context, ...args], { onStdout })
    handles.push(handle)
    return handle
  }

  async function watch(kind: Kind, resource: string) {
    const documents: string[] = []
    const listed = createDocumentSplitter((document) => documents.push(document))
    const list = await kubectl(["get", resource, "-o", "json"], (chunk) => listed.push(chunk)).exited
    if (stopped || list.code !== 0) {
      return
    }
    const objects = documents.length === 1 ? parseList(documents[0] ?? "") : null
    if (objects) {
      options.store.applyList(kind, objects)
    }
    const events = createDocumentSplitter((document) => {
      const event = parseWatchEvent(document)
      if (event) {
        options.store.applyEvent(kind, event)
      }
    })
    kubectl(["get", resource, "--watch", "--output-watch-events", "-o", "json"], (chunk) => events.push(chunk))
  }

  for (const { kind, resource } of RESOURCES) {
    void watch(kind, resource)
  }

  return {
    stop: () => {
      stopped = true
      for (const handle of handles) {
        handle.stop()
      }
    },
  }
}
