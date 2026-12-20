import { type Frame, type Rect, Table, type TableColumn, type TableRow, text, truncate, widthOf, wrap } from "tui"
import type { Store, WarningEvent } from "../store/store.ts"
import { clock } from "./clock.ts"
import { drawRetryError, GAP, widestCell } from "./table-tabs.ts"
import { fromColumn, sidewaysStep, widest, type Wrapping } from "./wrapping.ts"

/**
 * The Events tab: the Warning Events that belong to the selected node, newest first. Wrapped, the
 * highlighted Event's whole message shows below the table; unwrapped, the messages scroll sideways.
 */
export interface EventsTab {
  /** Draws the Events of the node `id` names in `rect`. */
  draw(frame: Frame, rect: Rect, id: string): void
  /** Whether the table of Events has the focus, as it was drawn last. */
  focused(): boolean
  /** Wraps or unwraps the messages, from their first column. */
  toggleWrap(): void
  /** Scrolls the unwrapped messages sideways, half their column to the right for 1 and to the left for -1. */
  sideways(step: number): void
}

/**
 * An Event's cells, in the columns' order: what it is about as kubectl names it, as `pod/<name>`,
 * and its message from the column `from` on.
 */
function cellsOf(event: WarningEvent, from = 0) {
  const object = `${event.kind.toLowerCase()}/${event.name}`
  return [clock(event.time), event.reason, object, fromColumn(event.message, from), String(event.count)]
}

/**
 * The columns, each as wide as its widest cell, but for the message, which takes what is left:
 * the objects give way first, so the messages keep room for their header.
 */
function columnsFor(rows: readonly TableRow[], room: number): TableColumn[] {
  const widest = (label: string, at: number) => widestCell(rows, label, at)
  const time = widest("Time", 0)
  const reason = widest("Reason", 1)
  const count = widest("Count", 4)
  const others = time + reason + count + 4 * GAP + widthOf("Message")
  return [
    { label: "Time", width: time },
    { label: "Reason", width: reason },
    { label: "Object", width: Math.max(0, Math.min(widest("Object", 2), room - others)) },
    { label: "Message" },
    { label: "Count", width: count, align: "right" },
  ]
}

/**
 * The rows the highlighted Event's message takes below a table of `events` in `area`, wrapped:
 * all it needs after an empty row, as long as the table keeps its rows or half of `area`, and the
 * last of them cut with an ellipsis when the message needs more.
 */
function messageRows(message: string, events: number, area: Rect) {
  const lines = wrap(message, area.columns)
  const table = Math.min(1 + events, Math.ceil(area.rows / 2))
  const room = Math.max(0, area.rows - table - 1)
  if (lines.length <= room) {
    return lines
  }
  if (room === 0) {
    return []
  }
  return [...lines.slice(0, room - 1), truncate(lines.slice(room - 1).join(" "), area.columns)]
}

export function createEventsTab(store: Store, wrapping: Wrapping): EventsTab {
  let hasFocus = false
  /** The node drawn last: another one shows its messages from their first column. */
  let shownId = ""
  /** While unwrapped, the messages' first column in view, the last it can be and their column's width, as drawn last. */
  let column = 0
  let columnLimit = 0
  let messageColumns = 0

  function draw(frame: Frame, rect: Rect, id: string) {
    const watch = store.watches().find((candidate) => candidate.kind === "Event")?.state
    const error = watch?.state === "retrying" ? watch.error : undefined
    const table = drawRetryError(frame, rect, error)
    if (id !== shownId) {
      shownId = id
      column = 0
    }
    const events = store.events(id)
    const full = events.map((event) => ({ value: event.id, cells: cellsOf(event) }))
    const columns = columnsFor(full, table.columns)
    // The Message column takes what the others and the gaps leave.
    const fixed = columns.reduce((sum, candidate) => sum + (candidate.width ?? 0), 0)
    messageColumns = Math.max(0, table.columns - fixed - (columns.length - 1) * GAP)
    columnLimit = wrapping.events ? 0 : Math.max(0, widest(events.map((event) => event.message)) - messageColumns)
    column = Math.min(column, columnLimit)
    const rows = column === 0 ? full : events.map((event) => ({ value: event.id, cells: cellsOf(event, column) }))
    Table.Root(
      frame,
      {
        id: "events",
        label: "Events",
        columns,
        rows,
        spacing: { columnGap: GAP },
        // Letters are the app's keys, not a search of the Events.
        typeahead: false,
      },
      (root) => {
        // Read while drawing, so the help line drawn after the pane shows this frame's focus.
        hasFocus = root.focusWithin
        const highlighted = root.api.current()
        const message = events.find((event) => event.id === highlighted)?.message
        const lines = wrapping.events && message !== undefined ? messageRows(message, events.length, table) : []
        // The table takes the rows it needs, the message the rows after it and an empty one.
        const height = lines.length > 0 ? Math.min(1 + events.length, table.rows - lines.length - 1) : table.rows
        Table.Content(root, { ...table, rows: height })
        lines.forEach((line, row) => text(frame, table.x, table.y + height + 1 + row, line, undefined, table))
      },
    )
    if (rows.length === 0 && watch?.state === "live") {
      text(frame, table.x, table.y + 1, "No Warning Events.", frame.theme.muted, table)
    }
  }

  return {
    draw,
    focused: () => hasFocus,
    toggleWrap: () => {
      wrapping.events = !wrapping.events
      column = 0
    },
    sideways: (step) => {
      column = Math.max(0, Math.min(columnLimit, column + step * sidewaysStep(messageColumns)))
    },
  }
}
