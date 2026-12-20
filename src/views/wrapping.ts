import { clusterAt, clusterEnd, clusterWidth, widthOf } from "tui"

/**
 * Whether each of the views `w` wraps and unwraps wraps its long lines. Each starts wrapped, and
 * the viewer keeps the choice while the app runs, across nodes, tabs and contexts.
 */
export interface Wrapping {
  events: boolean
  yaml: boolean
  stream: boolean
}

/** Every view wrapped, as each starts. */
export function startWrapped(): Wrapping {
  return { events: true, yaml: true, stream: true }
}

/**
 * The part of `line` from the column `offset` on, as an unwrapped view scrolled sideways shows
 * it: a wide character the offset falls inside leaves a space for its half in view.
 */
export function fromColumn(line: string, offset: number): string {
  let index = 0
  let skipped = 0
  while (index < line.length && skipped < offset) {
    const cluster = clusterAt(line, index)
    skipped += clusterWidth(cluster)
    index = clusterEnd(cluster)
  }
  return " ".repeat(Math.max(0, skipped - offset)) + line.slice(index)
}

/** How far Left and Right scroll a view `columns` wide sideways: half of it, as `less` does. */
export function sidewaysStep(columns: number) {
  return Math.max(1, Math.floor(columns / 2))
}

/** The widest of `lines`, in columns. */
export function widest(lines: readonly string[]) {
  let most = 0
  for (const line of lines) {
    most = Math.max(most, widthOf(line))
  }
  return most
}
