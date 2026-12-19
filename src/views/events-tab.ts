import { type Frame, type Key, type Rect, Table, type TableColumn, type TableRow, text, truncate, widthOf } from "tui"
import type { Store, WarningEvent } from "../store/store.ts"
import type { VerticalArrow } from "./arrows.ts"
import { clock } from "./clock.ts"
import { phaseStyle } from "./phase-style.ts"

/** The Events tab: the Warning Events that belong to the selected node, newest first. */
export interface EventsTab {
  /** Draws the Events of the node `id` names in `rect`. */
  draw(frame: Frame, rect: Rect, id: string): void
  /** Whether the table of Events has the focus, as it was drawn last. */
  focused(): boolean
  /** Moves the highlighted Event as the arrow key `direction` does, for a key that stands for it. */
  move(key: Key, direction: VerticalArrow): boolean
}

/** The cells between two columns. */
const GAP = 2

/** An Event's cells, in the columns' order: what it is about as kubectl names it, as `pod/<name>`. */
function cellsOf(event: WarningEvent) {
  return [clock(event.time), event.reason, `${event.kind.toLowerCase()}/${event.name}`, event.message, String(event.count)]
}

/**
 * The columns, each as wide as its widest cell, but for the message, which takes what is left:
 * the objects give way first, so the messages keep room for their header.
 */
function columnsFor(rows: readonly TableRow[], room: number): TableColumn[] {
  const widest = (label: string, at: number) =>
    Math.max(widthOf(label), ...rows.map((row) => widthOf(row.cells[at] ?? "")))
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

export function createEventsTab(store: Store): EventsTab {
  let hasFocus = false
  let navigate: (key: Key) => boolean = () => false

  function draw(frame: Frame, rect: Rect, id: string) {
    const watch = store.watches().find((candidate) => candidate.kind === "Event")?.state
    const error = watch?.state === "retrying" ? watch.error : undefined
    // A watch that is retrying says why on the tab's last row.
    const table = error === undefined ? rect : { ...rect, rows: Math.max(0, rect.rows - 1) }
    if (error !== undefined && rect.rows > 0) {
      const line = truncate(`! ${error}`, rect.columns)
      text(frame, rect.x, rect.y + rect.rows - 1, line, phaseStyle(frame.theme, "failed"), rect)
    }
    const rows = store.events(id).map((event) => ({ value: event.id, cells: cellsOf(event) }))
    Table.Root(
      frame,
      {
        id: "events",
        label: "Events",
        columns: columnsFor(rows, table.columns),
        rows,
        spacing: { columnGap: GAP },
        // Letters are the app's keys, not a search of the Events.
        typeahead: false,
      },
      (root) => {
        // Read while drawing, so the help line drawn after the pane shows this frame's focus.
        hasFocus = root.focusWithin
        navigate = (key) => root.api.navigate(key)
        Table.Content(root, table)
      },
    )
    if (rows.length === 0 && watch?.state === "live") {
      text(frame, table.x, table.y + 1, "No Warning Events.", frame.theme.muted, table)
    }
  }

  return {
    draw,
    focused: () => hasFocus,
    move: (key, direction) => navigate({ ...key, name: direction, base: direction, text: "" }),
  }
}
