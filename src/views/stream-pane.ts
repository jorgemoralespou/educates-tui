import {
  createFilter,
  createPopup,
  drawBox,
  drawMatches,
  type Frame,
  Input,
  type Rect,
  ScrollArea,
  text,
  truncate,
} from "tui"
import { splitNodeId } from "../store/node-id.ts"
import type { Store, StreamEntry } from "../store/store.ts"
import { clock } from "./clock.ts"
import { phaseStyle } from "./phase-style.ts"
import { rootLabel } from "./portal-tree.ts"

/** The filter input's id: its field's focus id is `stream-filter/field`. */
const FILTER = "stream-filter"

/** The activity stream's pane, with the view state that keeps its place while entries arrive. */
export interface StreamPane {
  /**
   * Draws the pane in `rect`, its border included, following the node `selected` while follow is
   * on. A `maximized` pane takes the focus when the part that had it isn't drawn.
   */
  draw(frame: Frame, rect: Rect, maximized: boolean, selected: string): void
  /** Scrolls the stream by `rows`, up when negative. */
  scroll(rows: number): boolean
  /** Whether the stream has the focus, as it was drawn last. */
  focused(): boolean
  /** Opens the filter's input with the focus, or gives the focus back to it. */
  openFilter(): void
  /** Whether the filter's input has the focus, as it was drawn last. */
  typing(): boolean
  /** Turns follow on or off: while it is on, the stream keeps the selected node's entries. */
  toggleFollow(): void
}

/** What the title calls a node: a resource by its kind and name, as the details pane does. */
function labelOf(id: string) {
  const parts = splitNodeId(id)
  return parts ? `${parts.kind} ${parts.name}` : rootLabel(id)
}

/** An entry's time, then what it is about and its text, as its row shows them. */
function partsOf(entry: StreamEntry) {
  const about = [entry.kind, entry.name].filter((part) => part !== "").join(" ")
  return { at: clock(entry.time), rest: `  ${about}  ${entry.text}` }
}

/** An entry as one line of text, which the filter tests: its row's text. */
function lineOf(entry: StreamEntry) {
  const { at, rest } = partsOf(entry)
  return `${at}${rest}`
}

/**
 * Draws one entry on the row `y` of `clip`: its time in the muted style, then its kind, name and
 * text in its group's colour, with what matches `query` highlighted.
 */
function drawEntry(frame: Frame, clip: Rect, y: number, entry: StreamEntry, query: string) {
  const { at, rest } = partsOf(entry)
  const x = drawMatches(frame, clip.x, y, at, query, frame.theme.muted, clip)
  const style = entry.group === undefined ? undefined : phaseStyle(frame.theme, entry.group)
  // An entry takes one row: what doesn't fit is cut with an ellipsis where the pane ends.
  drawMatches(frame, x, y, truncate(rest, Math.max(0, clip.x + clip.columns - x)), query, style, clip)
}

/** Whether the list `next` is the list `last` with entries added at its end, and none dropped. */
function appends(last: readonly StreamEntry[], next: readonly StreamEntry[]) {
  const first = last[0]
  const final = last[last.length - 1]
  return (
    first === undefined ||
    (next.length >= last.length && next[0]?.seq === first.seq && next[last.length - 1]?.seq === final?.seq)
  )
}

export function createStreamPane(store: Store): StreamPane {
  /** Whether the newest entry stays in view: until the stream is scrolled back. */
  let following = true
  /** While scrolled back, the first entry in view, by its place in the stream. */
  let top = 0
  /** The first row in view, and the last it can be, as drawn last. */
  let offset = 0
  let limit = 0
  /** The entries drawn last: those the filter kept. */
  let entries: readonly StreamEntry[] = []
  let hasFocus = false
  /** Whether the filter's input has the focus, as it was drawn last. */
  let inputFocus = false
  /** The filter's text, which an entry's row has to hold to be shown. */
  let query = ""
  /** Whether the filter's input is open. */
  let editing = false
  /** Whether the input takes the focus back in the next frame. */
  let refocus = false
  /**
   * Whether the input takes the focus as its layer opens: when `/` opens it, but not when a hidden
   * stream shows it again after it had lost the focus.
   */
  let focusOnOpen = false
  /** Whether the input had the focus when it was drawn last. */
  let inputHadFocus = false
  /** Whether the stream follows the selected node. */
  let followOn = false
  /** The node the stream follows, as drawn last. */
  let followed: string | undefined
  /** The stream the filter tests, the node it followed, and its rows' lines. */
  let listed: readonly StreamEntry[] = []
  let listedFollowing: string | undefined
  let lines: string[] = []
  let filter = createFilter()
  // The input opens as a layer that takes the focus and gives it back where it was when it closes.
  const input = createPopup({
    open: {
      get: () => editing,
      set: (open, reason) => {
        editing = open
        if (!open && reason === "escape-key") {
          query = ""
        }
        return true
      },
    },
    modal: () => false,
    initialFocus: () => (focusOnOpen ? FILTER : undefined),
    // A layer a hidden stream takes away while the input lacks the focus leaves the focus where it is.
    restoreFocus: () => inputHadFocus,
  })

  /** Puts the row `next` first in view, following the newest entry again when it is the last row. */
  function place(next: number) {
    offset = Math.max(0, Math.min(limit, next))
    following = offset >= limit
    top = entries[offset]?.seq ?? 0
  }

  /** The entries the filter keeps from the stream. */
  function filtered(frame: Frame) {
    const stream = store.stream(followed)
    // The filter reads its list as one that only grows: one that dropped entries is a new list.
    if (followed !== listedFollowing || !appends(listed, stream)) {
      filter = createFilter()
      // The entries left of the last list, once the oldest are dropped, keep their lines.
      const left = followed === listedFollowing ? listed.findIndex((entry) => entry.seq === stream[0]?.seq) : -1
      lines = left < 0 ? [] : lines.slice(left)
    }
    for (let at = lines.length; at < stream.length; at++) {
      const entry = stream[at]
      lines.push(entry ? lineOf(entry) : "")
    }
    listed = stream
    listedFollowing = followed
    filter.update(lines, query)
    if (!filter.done) {
      // A long stream is tested a few milliseconds a frame.
      frame.animate()
    }
    const kept: StreamEntry[] = []
    for (let match = 0; match < filter.count; match++) {
      const entry = stream[filter.at(match)]
      if (entry) {
        kept.push(entry)
      }
    }
    return kept
  }

  /** Draws the filter's input on the row `row`, after a `/`. */
  function drawInput(frame: Frame, row: Rect) {
    input.register(frame, { id: `${FILTER}-layer`, owner: FILTER, rect: row })
    const x = text(frame, row.x, row.y, "/ ", frame.theme.muted, row)
    Input.Root(
      frame,
      {
        id: FILTER,
        label: "Filter",
        value: query,
        onValueChange: (value) => {
          query = value
        },
        onSubmit: () => {
          input.close("submit")
        },
      },
      (root) => {
        Input.Field(root, { ...row, x, columns: Math.max(0, row.x + row.columns - x) })
        inputFocus = root.focusWithin
      },
    )
    if (inputHadFocus && !inputFocus) {
      focusOnOpen = false
    }
    inputHadFocus = inputFocus
    if (refocus) {
      refocus = false
      frame.focus(FILTER)
    }
  }

  /** The pane's title: what it is, then the filter's text and the node it follows. */
  function title() {
    const parts = ["Activity"]
    if (query !== "") {
      parts.push(`filter "${query}"`)
    }
    if (followed !== undefined) {
      parts.push(`following ${labelOf(followed)}`)
    }
    return parts.join(" · ")
  }

  function draw(frame: Frame, rect: Rect, maximized: boolean, selected: string) {
    followed = followOn ? selected : undefined
    const inside = drawBox(frame.cells, rect, { title: title(), style: frame.styles.style(frame.theme.muted) })
    const body = { ...inside, x: inside.x + 1, columns: Math.max(0, inside.columns - 2) }
    inputFocus = false
    // The input takes the pane's last row.
    const area = editing ? { ...body, rows: Math.max(0, body.rows - 1) } : body
    entries = filtered(frame)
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
          // A filter or a followed node that keeps no entry says so.
          if (entries.length === 0 && (query !== "" || followed !== undefined)) {
            text(frame, viewport.rect.x, viewport.rect.y, "No entries match.", frame.theme.muted, viewport.rect)
          }
          const first = viewport.api.offset()
          for (let row = 0; row < viewport.rect.rows && first + row < entries.length; row++) {
            const entry = entries[first + row]
            if (entry) {
              drawEntry(frame, viewport.rect, viewport.rect.y + row, entry, query)
            }
          }
        }),
    )
    if (editing && body.rows > 0) {
      drawInput(frame, { ...body, y: body.y + body.rows - 1, rows: 1 })
    }
  }

  return {
    draw,
    scroll: (rows) => {
      place(offset + rows)
      return true
    },
    focused: () => hasFocus,
    typing: () => inputFocus,
    toggleFollow: () => {
      followOn = !followOn
    },
    openFilter: () => {
      focusOnOpen = true
      if (editing) {
        refocus = true
      }
      input.open("filter-key")
    },
  }
}
