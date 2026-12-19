import { type Frame, type Rect, Table, type TableColumn, type TableRow, text, widthOf } from "tui"
import type { ProcessRunner } from "../runner/process-runner.ts"
import { type PodScope, type PodSummary, type PodWatch, watchPods } from "../sources/pods.ts"
import { age } from "./age.ts"

export interface PodsTabOptions {
  runner: ProcessRunner
  /** The kube context in view. */
  context: string
  /** Draws the app again: the pod watches call it on every change. */
  redraw: () => void
}

/** The Pods tab: the pods of the selected node, watched only while the tab is drawn. */
export interface PodsTab {
  /** Draws the pods of `scopes` in `rect`, watching them until it is drawn for others or stopped. */
  draw(frame: Frame, rect: Rect, scopes: readonly PodScope[]): void
  /** Stops the pod watches: the tab is closed. Drawing it again starts them again. */
  stop(): void
}

/** The cells between two columns. */
const GAP = 2

/** What tells one set of scopes from another. */
function keyOf(scopes: readonly PodScope[]) {
  return scopes.map((scope) => `${scope.namespace} ${scope.selector ?? ""}`).join("\n")
}

/** A pod's cells, in the columns' order. */
function cellsOf(pod: PodSummary) {
  return [
    pod.name,
    pod.phase ?? "–",
    `${pod.ready}/${pod.containers}`,
    String(pod.restarts),
    age(pod.created),
    pod.waiting.join(", "),
  ]
}

/**
 * The columns, each as wide as its widest cell, but for the waiting reasons, which take what is
 * left: the names give way first, so the reasons keep room for their header.
 */
function columnsFor(rows: readonly TableRow[], room: number): TableColumn[] {
  const widest = (label: string, at: number) =>
    Math.max(widthOf(label), ...rows.map((row) => widthOf(row.cells[at] ?? "")))
  const phase = widest("Phase", 1)
  const ready = widest("Ready", 2)
  const restarts = widest("Restarts", 3)
  const created = widest("Age", 4)
  const others = phase + ready + restarts + created + 5 * GAP + widthOf("Waiting")
  return [
    { label: "Name", width: Math.max(0, Math.min(widest("Name", 0), room - others)) },
    { label: "Phase", width: phase },
    { label: "Ready", width: ready },
    { label: "Restarts", width: restarts, align: "right" },
    { label: "Age", width: created, align: "right" },
    { label: "Waiting" },
  ]
}

export function createPodsTab(options: PodsTabOptions): PodsTab {
  /** The watch of the scopes drawn last, while the tab is open. */
  let watching: { key: string; watch: PodWatch } | null = null

  function stop() {
    watching?.watch.stop()
    watching = null
  }

  /** Watches `scopes`, and stops watching any others. */
  function follow(scopes: readonly PodScope[]) {
    const key = keyOf(scopes)
    if (watching?.key === key) {
      return watching.watch
    }
    stop()
    const watch = watchPods({ runner: options.runner, context: options.context, scopes, onChange: options.redraw })
    watching = { key, watch }
    return watch
  }

  function draw(frame: Frame, rect: Rect, scopes: readonly PodScope[]) {
    const watch = follow(scopes)
    const rows = watch.pods().map((pod) => ({ value: `${pod.namespace}/${pod.name}`, cells: cellsOf(pod) }))
    Table.Root(
      frame,
      {
        id: "pods",
        label: "Pods",
        columns: columnsFor(rows, rect.columns),
        rows,
        spacing: { columnGap: GAP },
        // Letters are the app's keys, not a search of the pods.
        typeahead: false,
      },
      (root) => Table.Content(root, rect),
    )
    if (rows.length === 0 && watch.listed()) {
      text(frame, rect.x, rect.y + 1, "No pods.", frame.theme.muted, rect)
    }
  }

  return { draw, stop }
}
