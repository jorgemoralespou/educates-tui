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
  widthOf,
  wrap,
} from "tui"
import { splitNodeId } from "../store/node-id.ts"
import type { Store, StreamEntry } from "../store/store.ts"
import { clock } from "./clock.ts"
import { phaseStyle } from "./phase-style.ts"
import { rootLabel } from "./portal-tree.ts"
import { fromColumn, sidewaysStep, type Wrapping } from "./wrapping.ts"

/** The filter input's id: its field's focus id is `stream-filter/field`. */
const FILTER = "stream-filter"

/** The activity stream's pane, with the view state that keeps its place while entries arrive. */
export interface StreamPane {
  /**
   * Draws the pane in `rect`, its border included, following the node `selected` while follow is
   * on. A `maximized` pane takes the focus when the part that had it isn't drawn.
   */
  draw(frame: Frame, rect: Rect, maximized: boolean, selected: string): void
  /** Whether the stream has the focus, as it was drawn last. */
  focused(): boolean
  /** Opens the filter's input with the focus, or gives the focus back to it. */
  openFilter(): void
  /** Whether the filter's input has the focus, as it was drawn last. */
  typing(): boolean
  /** Turns follow on or off: while it is on, the stream keeps the selected node's entries. */
  toggleFollow(): void
  /** Whether the stream wraps its entries: each takes the rows it needs, or one row cut at the edge. */
  wrapped(): boolean
  /** Wraps or unwraps the entries, from their first column. */
  toggleWrap(): void
  /** Scrolls the unwrapped entries' text sideways, half its width to the right for 1 and to the left for -1. */
  sideways(step: number): void
}

/** What the title calls a node: a resource by its kind and name, as the details pane does. */
function labelOf(id: string) {
  const parts = splitNodeId(id)
  return parts ? `${parts.kind} ${parts.name}` : rootLabel(id)
}

/** The columns between an entry's time and its text. */
const GAP = "  "

/** An entry's time, and what it is about with its text, which its rows show after the time. */
function partsOf(entry: StreamEntry) {
  const about = [entry.kind, entry.name].filter((part) => part !== "").join(" ")
  return { at: clock(entry.time), text: `${about}${GAP}${entry.text}` }
}

/** An entry as one line of text, which the filter tests: its row's text, unwrapped. */
function lineOf(entry: StreamEntry) {
  const { at, text } = partsOf(entry)
  return `${at}${GAP}${text}`
}

/** The column an entry's text starts at, after its time. */
function textColumn(entry: StreamEntry) {
  return widthOf(clock(entry.time)) + GAP.length
}

/** The rows an entry's text takes wrapped in a stream `columns` wide: it wraps in what its time leaves. */
function wrappedRows(entry: StreamEntry, columns: number) {
  const rows = wrap(partsOf(entry).text, Math.max(1, columns - textColumn(entry)))
  return rows.length > 0 ? rows.map((row, at) => (at === 0 ? row : row.trimStart())) : [""]
}

/**
 * Draws the row `row` of one entry, given as `line`, on the row `y` of `clip`: on its first row its
 * time in the muted style, then on each row its kind, name and text in its group's colour, with
 * what matches `query` highlighted.
 */
function drawEntryRow(frame: Frame, clip: Rect, y: number, entry: StreamEntry, row: number, line: string, query: string) {
  const { at } = partsOf(entry)
  if (row === 0) {
    drawMatches(frame, clip.x, y, at, query, frame.theme.muted, clip)
  }
  const style = entry.group === undefined ? undefined : phaseStyle(frame.theme, entry.group)
  drawMatches(frame, clip.x + textColumn(entry), y, line, query, style, clip)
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

/** The stream pane, wrapping its entries as `wrapping` says. */
export function createStreamPane(store: Store, wrapping: Wrapping): StreamPane {
  /** Whether the newest entry stays in view: until the stream is scrolled back. */
  let following = true
  /** While scrolled back, the entry first in view, by its place in the stream, and its first row in view. */
  let top = 0
  let within = 0
  /** The first row in view, and the last it can be, as drawn last. */
  let offset = 0
  let limit = 0
  /** The entries drawn last: those the filter kept. */
  let entries: readonly StreamEntry[] = []
  /** The row each entry drawn last starts at, and the rows of them all. */
  let starts: number[] = []
  let total = 0
  /** The rows each entry takes wrapped, by its place in the stream, at the width `heightsColumns`. */
  let heights = new Map<number, number>()
  let heightsColumns = 0
  /** While unwrapped, the text's first column in view, the last it can be and its width, as drawn last. */
  let column = 0
  let columnLimit = 0
  let textColumns = 0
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

  /** The entry whose rows hold the row `row`: the last that starts at it or before. */
  function entryAt(row: number) {
    let low = 0
    let high = starts.length - 1
    let found = 0
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      if ((starts[middle] ?? 0) <= row) {
        found = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    return found
  }

  /** Puts the row `next` first in view, following the newest entry again when it is the last row. */
  function place(next: number) {
    offset = Math.max(0, Math.min(limit, next))
    following = offset >= limit
    const at = entryAt(offset)
    top = entries[at]?.seq ?? 0
    within = offset - (starts[at] ?? 0)
  }

  /** The rows `entry` takes at `columns` wide: one unwrapped, those its text needs wrapped. */
  function heightOf(entry: StreamEntry, columns: number) {
    if (!wrapping.stream) {
      return 1
    }
    let height = heights.get(entry.seq)
    if (height === undefined) {
      height = wrappedRows(entry, columns).length
      heights.set(entry.seq, height)
    }
    return height
  }

  /** Lays the entries out at `columns` wide: the row each starts at, and the rows of them all. */
  function layOut(columns: number) {
    if (columns !== heightsColumns) {
      heights = new Map()
      heightsColumns = columns
    }
    starts = []
    total = 0
    for (const entry of entries) {
      starts.push(total)
      total += heightOf(entry, columns)
    }
    // The heights of entries gone from the stream are dropped once they outnumber those kept.
    if (heights.size > 2 * entries.length + 64) {
      const kept = new Map<number, number>()
      for (const entry of entries) {
        const height = heights.get(entry.seq)
        if (height !== undefined) {
          kept.set(entry.seq, height)
        }
      }
      heights = kept
    }
  }

  /**
   * Draws the rows in view from the row `first` in `clip`: each entry's rows wrapped, or its one
   * row unwrapped, its text from the column scrolled to and cut with an ellipsis at the edge.
   */
  function drawRows(frame: Frame, clip: Rect, first: number) {
    let at = entryAt(first)
    let skip = first - (starts[at] ?? 0)
    columnLimit = 0
    for (let y = 0; y < clip.rows && at < entries.length; at++) {
      const entry = entries[at]
      if (!entry) {
        break
      }
      let lines: string[]
      if (wrapping.stream) {
        lines = wrappedRows(entry, heightsColumns)
      } else {
        const { text } = partsOf(entry)
        textColumns = Math.max(0, clip.columns - textColumn(entry))
        columnLimit = Math.max(columnLimit, widthOf(text) - textColumns)
        lines = [truncate(fromColumn(text, column), textColumns)]
      }
      for (let row = skip; row < lines.length && y < clip.rows; row++, y++) {
        drawEntryRow(frame, clip, clip.y + y, entry, row, lines[row] ?? "", query)
      }
      skip = 0
    }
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
    // The last column is kept for the scroll bar, so the rows don't wrap again when it shows.
    layOut(area.columns - 1)
    limit = Math.max(0, total - area.rows)
    if (!following) {
      // The entry first in view keeps its place while older ones are dropped and newer ones come.
      const at = entries.findIndex((entry) => entry.seq >= top)
      const entry = entries[at]
      // Its row in view stays, as long as it still has that many rows.
      const kept = entry?.seq === top ? Math.min(within, heightOf(entry, heightsColumns) - 1) : 0
      place(at < 0 ? limit : (starts[at] ?? 0) + kept)
    }
    if (following) {
      offset = limit
    }
    ScrollArea.Root(
      frame,
      {
        id: "stream",
        label: "Activity",
        total,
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
          drawRows(frame, viewport.rect, viewport.api.offset())
        }),
    )
    if (editing && body.rows > 0) {
      drawInput(frame, { ...body, y: body.y + body.rows - 1, rows: 1 })
    }
  }

  return {
    draw,
    focused: () => hasFocus,
    typing: () => inputFocus,
    toggleFollow: () => {
      followOn = !followOn
    },
    wrapped: () => wrapping.stream,
    toggleWrap: () => {
      wrapping.stream = !wrapping.stream
      column = 0
    },
    sideways: (step) => {
      column = Math.max(0, Math.min(columnLimit, column + step * sidewaysStep(textColumns)))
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
