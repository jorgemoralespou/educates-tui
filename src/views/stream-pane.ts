import { drawBox, type Frame, type Rect, ScrollArea, text, truncate } from "tui"
import type { Store, StreamEntry } from "../store/store.ts"
import { phaseStyle } from "./phase-style.ts"

/** The activity stream's pane, with the view state that keeps its place while entries arrive. */
export interface StreamPane {
  /**
   * Draws the pane in `rect`, its border included. A `maximized` pane takes the focus when the
   * part that had it isn't drawn.
   */
  draw(frame: Frame, rect: Rect, maximized: boolean): void
  /** Scrolls the stream by `rows`, up when negative. */
  scroll(rows: number): boolean
  /** Whether the stream has the focus, as it was drawn last. */
  focused(): boolean
}

function twoDigits(value: number) {
  return String(value).padStart(2, "0")
}

/** A time of day, in the local time zone, to the second. */
function clock(time: number) {
  const date = new Date(time)
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}:${twoDigits(date.getSeconds())}`
}

/** Draws one entry on the row `y` of `clip`: its time, then its kind, name and text in its group's colour. */
function drawEntry(frame: Frame, clip: Rect, y: number, entry: StreamEntry) {
  const at = text(frame, clip.x, y, clock(entry.time), frame.theme.muted, clip)
  const about = [entry.kind, entry.name].filter((part) => part !== "").join(" ")
  const style = entry.group === undefined ? undefined : phaseStyle(frame.theme, entry.group)
  // An entry takes one row: what doesn't fit is cut with an ellipsis where the pane ends.
  text(frame, at, y, truncate(`  ${about}  ${entry.text}`, Math.max(0, clip.x + clip.columns - at)), style, clip)
}

export function createStreamPane(store: Store): StreamPane {
  /** Whether the newest entry stays in view: until the stream is scrolled back. */
  let following = true
  /** While scrolled back, the first entry in view, by its place in the stream. */
  let top = 0
  /** The first row in view, and the last it can be, as drawn last. */
  let offset = 0
  let limit = 0
  /** The entries drawn last. */
  let entries: readonly StreamEntry[] = []
  let hasFocus = false

  /** Puts the row `next` first in view, following the newest entry again when it is the last row. */
  function place(next: number) {
    offset = Math.max(0, Math.min(limit, next))
    following = offset >= limit
    top = entries[offset]?.seq ?? 0
  }

  function draw(frame: Frame, rect: Rect, maximized: boolean) {
    const inside = drawBox(frame.cells, rect, { title: "Activity", style: frame.styles.style(frame.theme.muted) })
    const area = { ...inside, x: inside.x + 1, columns: Math.max(0, inside.columns - 2) }
    entries = store.stream()
    limit = Math.max(0, entries.length - area.rows)
    if (!following) {
      // The entry first in view keeps its place while older ones are dropped and newer ones come.
      const at = entries.findIndex((entry) => entry.seq >= top)
      place(at < 0 ? limit : at)
    }
    if (following) {
      offset = limit
    }
    ScrollArea.Root(
      frame,
      {
        id: "stream",
        label: "Activity",
        total: entries.length,
        offset,
        onOffsetChange: (next) => place(next),
        autoFocus: maximized,
      },
      (root) =>
        ScrollArea.Viewport(root, area, (viewport) => {
          // Read while drawing, so the help line drawn after the pane shows this frame's focus.
          hasFocus = viewport.focused
          const first = viewport.api.offset()
          for (let row = 0; row < viewport.rect.rows && first + row < entries.length; row++) {
            const entry = entries[first + row]
            if (entry) {
              drawEntry(frame, viewport.rect, viewport.rect.y + row, entry)
            }
          }
        }),
    )
  }

  return {
    draw,
    scroll: (rows) => {
      place(offset + rows)
      return true
    },
    focused: () => hasFocus,
  }
}
