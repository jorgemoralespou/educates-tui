import { type Frame, type Rect, type TableRow, text, truncate, widthOf } from "tui"
import { phaseStyle } from "./phase-style.ts"

/** The cells between two columns of the Events and Pods tables. */
export const GAP = 2

/** How wide the column `at` has to be for its header `label` and each row's cell. */
export function widestCell(rows: readonly TableRow[], label: string, at: number) {
  return Math.max(widthOf(label), ...rows.map((row) => widthOf(row.cells[at] ?? "")))
}

/**
 * Draws why a tab's watch is retrying on the last row of `rect`, and gives the rows left for its
 * table: all of `rect` while the watch isn't retrying.
 */
export function drawRetryError(frame: Frame, rect: Rect, error: string | undefined): Rect {
  if (error === undefined) {
    return rect
  }
  if (rect.rows > 0) {
    const line = truncate(`! ${error}`, rect.columns)
    text(frame, rect.x, rect.y + rect.rows - 1, line, phaseStyle(frame.theme, "failed"), rect)
  }
  return { ...rect, rows: Math.max(0, rect.rows - 1) }
}
