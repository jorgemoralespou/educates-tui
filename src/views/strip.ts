import { type Frame, type Rect, text, widthOf } from "tui"
import type { Store } from "../store/store.ts"
import { phaseStyle } from "./phase-style.ts"

/** The mark the strip ends with while any watch is retrying, or "" while none is. */
function retryMark(store: Store) {
  const retrying = store.watches().filter((watch) => watch.state.state === "retrying").length
  return retrying === 0 ? "" : `! ${retrying} ${retrying === 1 ? "watch" : "watches"} retrying`
}

/**
 * Draws the strip: the context in view, whether it has no Educates 4 install, and at its right end
 * the mark of any watch retrying.
 */
export function drawStrip(frame: Frame, rect: Rect, context: string, store: Store) {
  const mark = retryMark(store)
  const markAt = rect.x + rect.columns - 1 - widthOf(mark)
  // The line's own text stops a column short of the mark.
  const line = { ...rect, x: rect.x + 1, columns: Math.max(0, markAt - rect.x - 2) }
  const at = text(frame, line.x, rect.y, `context ${context}`, undefined, line)
  if (store.install() === "not-installed") {
    text(frame, at, rect.y, " · no Educates 4 install", frame.theme.warning, line)
  }
  if (mark !== "") {
    text(frame, markAt, rect.y, mark, phaseStyle(frame.theme, "failed"), rect)
  }
}
