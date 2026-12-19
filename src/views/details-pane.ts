import { drawBox, type Frame, type Rect, ScrollArea, type StyleInput, Tabs, text, type Theme, wrap } from "tui"
import type { KubeObject } from "../sources/kube.ts"
import type { PhaseGroup } from "../store/phase.ts"
import type { Details, SessionCount, Store } from "../store/store.ts"
import { age } from "./age.ts"
import { phaseStyle } from "./phase-style.ts"
import type { PodsTab } from "./pods-tab.ts"
import { yamlOf, yamlRows } from "./yaml.ts"

/** The details pane's tabs. Events come later. */
const TABS = [
  { value: "status", label: "Status" },
  { value: "pods", label: "Pods" },
  { value: "yaml", label: "YAML" },
]

/**
 * The tabs a node has: every tab on a portal, an environment or a session, Status and YAML on a
 * workshop, which has no pods, and only Status on a node without details.
 */
function tabsOf(details: Details | null) {
  if (!details) {
    return TABS.filter((candidate) => candidate.value === "status")
  }
  return details.kind === "Workshop" ? TABS.filter((candidate) => candidate.value !== "pods") : TABS
}

/**
 * The id of the scroll area the Status and the YAML draw their body in: one id for both, so the
 * focus stays in the pane when one of them opens in place of the other.
 */
const BODY = "details-body"

/** What a missing value shows. */
const NONE = "–"

/** One field of a Status: its label, and its value, which a copy takes whole. */
export interface Field {
  label: string
  /** One or more lines. */
  value: string
  /** The value's style, when it isn't the pane's own. */
  style?: StyleInput
}

/** One row of the Status as drawn: a field's label on its first row, and a line of its value. */
interface Row {
  field: number
  label: string
  line: string
}

/** Where a key moves the highlighted field. */
export type FieldMove = "previous" | "next" | "first" | "last"

/** The details of the node selected in the tree, in tabs, with the view state they keep. */
export interface DetailsPane {
  /** Draws the pane in `rect`, its border included, for the node `selected` names. */
  draw(frame: Frame, rect: Rect, selected: string): void
  /** Opens the tab `tab` names; false when the pane has no such tab. */
  open(tab: string): boolean
  /** Moves the highlighted field; false when it can't move that way. */
  move(to: FieldMove): boolean
  /** Scrolls the YAML by `rows`, up when negative; false when the YAML tab isn't open. */
  scroll(rows: number): boolean
  /** The tab drawn last. */
  tab(): string
  /** Whether the details pane has the focus. */
  focused(): boolean
  /** The highlighted field of the Status drawn last, or null when it has none: what a copy takes. */
  field(): Field | null
}

/** A count of sessions by phase on one line, or "none". */
function sessionCounts(counts: readonly SessionCount[]) {
  if (counts.length === 0) {
    return "none"
  }
  return counts.map(({ phase, count }) => `${count} ${phase ?? "without a phase"}`).join(" · ")
}

/** A value as a field shows it: "–" when there is none. */
function shown(value: string | number | undefined) {
  return value === undefined || value === "" ? NONE : String(value)
}

function phaseField(theme: Theme, details: { phase: string | undefined; group: PhaseGroup }): Field {
  return { label: "Phase", value: shown(details.phase), style: phaseStyle(theme, details.group) }
}

function messageField(details: { message: string | undefined }): Field {
  return { label: "Message", value: shown(details.message) }
}

/** A list of names, one a line, or "–" when there are none. */
function names(values: readonly string[]) {
  return values.length > 0 ? values.join("\n") : NONE
}

/**
 * The Status fields of a node, by its kind. Each case reads the details it narrows to one kind:
 * natively, only a single kind's case narrows the union.
 */
function statusFields(theme: Theme, details: Details): Field[] {
  switch (details.kind) {
    case "TrainingPortal":
      return [
        phaseField(theme, details),
        messageField(details),
        { label: "URL", value: shown(details.url) },
        { label: "Namespace", value: shown(details.namespace) },
        { label: "Workshops", value: names(details.workshops) },
        { label: "Environments", value: String(details.environments) },
        { label: "Sessions", value: sessionCounts(details.sessions) },
      ]
    case "WorkshopEnvironment":
      return [
        phaseField(theme, details),
        messageField(details),
        { label: "Workshop", value: shown(details.workshop) },
        { label: "Portal", value: shown(details.portal) },
        { label: "Namespace", value: details.namespace },
        { label: "Capacity", value: shown(details.capacity) },
        { label: "Reserved", value: shown(details.reserved) },
        { label: "Sessions", value: sessionCounts(details.sessions) },
      ]
    case "WorkshopSession": {
      const allocation = details.allocation
      const fields: Field[] = [
        phaseField(theme, details),
        messageField(details),
        { label: "URL", value: shown(details.url) },
        { label: "Environment", value: shown(details.environment) },
        { label: "Portal", value: shown(details.portal) },
        { label: "Workshop", value: shown(details.workshop) },
        { label: "Namespace", value: shown(details.namespace) },
        { label: "Age", value: age(details.created) },
        allocation
          ? { label: "Allocation", value: shown(allocation.phase), style: phaseStyle(theme, allocation.group) }
          : { label: "Allocation", value: "none" },
        { label: "User", value: shown(allocation?.user) },
      ]
      if (allocation?.message !== undefined) {
        fields.push({ label: "Allocation message", value: allocation.message })
      }
      return fields
    }
    case "Workshop":
      // A workshop has no phase and no message.
      return [
        { label: "Title", value: shown(details.title) },
        { label: "Difficulty", value: shown(details.difficulty) },
        { label: "Duration", value: shown(details.duration) },
        { label: "URL", value: shown(details.url) },
        { label: "Portals", value: names(details.portals) },
        { label: "Environments", value: names(details.environments) },
      ]
  }
}

/** The rows the fields take at `columns` wide, each value wrapped beside its label. */
function layOut(fields: readonly Field[], columns: number) {
  const labels = Math.max(0, ...fields.map((field) => field.label.length)) + 2
  const width = Math.max(1, columns - labels)
  const rows: Row[] = []
  fields.forEach((field, at) => {
    const lines = field.value.split("\n").flatMap((line) => {
      const wrapped = wrap(line, width)
      return wrapped.length > 0 ? wrapped : [""]
    })
    lines.forEach((line, row) => rows.push({ field: at, label: row === 0 ? field.label : "", line }))
  })
  return { rows, labels }
}

export function createDetailsPane(store: Store, pods: PodsTab): DetailsPane {
  let tab = "status"
  /** The tabs the node drawn last has, and the one it showed. */
  let tabs = tabsOf(null)
  let shown = "status"
  let offset = 0
  /** The first row of the YAML in view, and the last it can be, as drawn last. */
  let yamlOffset = 0
  let yamlLimit = 0
  let hasFocus = false
  /** The node drawn last: another one starts at its first field, scrolled to the top. */
  let shownNode = ""
  /** The fields drawn last, and the index of the highlighted one. */
  let fields: Field[] = []
  let highlighted = 0
  /** Whether the next draw scrolls the highlighted field into view: after it moved. */
  let reveal = false

  /** Scrolls so that every row of the highlighted field is in view, or its first when it's taller. */
  function revealHighlighted(rows: readonly Row[], height: number) {
    const first = rows.findIndex((row) => row.field === highlighted)
    let last = first
    while (rows[last + 1]?.field === highlighted) {
      last++
    }
    if (first < 0) {
      return
    }
    if (last >= offset + height) {
      offset = last - height + 1
    }
    if (first < offset) {
      offset = first
    }
  }

  function drawStatus(frame: Frame, area: Rect, details: Details | null) {
    const muted = frame.theme.muted
    fields = details ? statusFields(frame.theme, details) : []
    highlighted = Math.max(0, Math.min(highlighted, fields.length - 1))
    // The last column is kept for the scroll bar, so the rows don't wrap again when it shows.
    const { rows, labels } = layOut(fields, area.columns - 1)
    if (reveal) {
      revealHighlighted(rows, area.rows)
      reveal = false
    }
    const hint = "Select a portal, an environment, a session or a workshop to see its status."
    ScrollArea.Root(
      frame,
      {
        id: BODY,
        label: "Status",
        total: details ? rows.length : 1,
        offset,
        onOffsetChange: (next, change) => {
          // The keys move the highlighted field, which the view follows: declined here, the keys
          // go on to the app's. The wheel scrolls.
          if (change.reason === "keyboard") {
            change.cancel()
            return
          }
          offset = next
        },
      },
      (root) =>
        ScrollArea.Viewport(root, area, (viewport) => {
          // Read while drawing, so the help line drawn after the pane shows this frame's focus.
          hasFocus = viewport.focused
          const { x, y } = viewport.rect
          if (!details) {
            wrap(hint, viewport.rect.columns).forEach((line, row) =>
              text(frame, x, y + row, line, muted, viewport.rect),
            )
            return
          }
          const first = viewport.api.offset()
          const { columns } = viewport.rect
          for (let at = 0; at < viewport.rect.rows && first + at < rows.length; at++) {
            const row = rows[first + at]
            const field = row ? fields[row.field] : undefined
            if (!row || !field) {
              continue
            }
            if (viewport.focused && row.field === highlighted) {
              const line = row.label.padEnd(labels) + row.line
              text(frame, x, y + at, line.padEnd(columns), frame.theme.highlight, viewport.rect)
              continue
            }
            text(frame, x, y + at, row.label, muted, viewport.rect)
            const style = field.value === NONE ? muted : field.style
            text(frame, x + labels, y + at, row.line, style, viewport.rect)
          }
        }),
    )
  }

  function drawYaml(frame: Frame, area: Rect, object: KubeObject) {
    // The last column is kept for the scroll bar, so the rows don't wrap again when it shows.
    const rows = yamlRows(yamlOf(object), area.columns - 1)
    yamlLimit = Math.max(0, rows.length - area.rows)
    ScrollArea.Root(
      frame,
      {
        id: BODY,
        label: "YAML",
        total: rows.length,
        offset: yamlOffset,
        onOffsetChange: (next) => {
          yamlOffset = next
        },
      },
      (root) =>
        ScrollArea.Viewport(root, area, (viewport) => {
          hasFocus = viewport.focused
          const { x, y } = viewport.rect
          const first = viewport.api.offset()
          for (let at = 0; at < viewport.rect.rows && first + at < rows.length; at++) {
            text(frame, x, y + at, rows[first + at] ?? "", undefined, viewport.rect)
          }
        }),
    )
  }

  function draw(frame: Frame, rect: Rect, selected: string) {
    if (selected !== shownNode) {
      shownNode = selected
      highlighted = 0
      offset = 0
      yamlOffset = 0
    }
    const details = store.details(selected)
    tabs = tabsOf(details)
    // A node without the open tab shows its first, and the open tab comes back with a node that has it.
    shown = tabs.some((candidate) => candidate.value === tab) ? tab : "status"
    const title = details ? `${details.kind} ${details.name}` : "Details"
    const inside = drawBox(frame.cells, rect, { title, style: frame.styles.style(frame.theme.muted) })
    const area = { ...inside, x: inside.x + 1, columns: Math.max(0, inside.columns - 2) }
    Tabs.Root(
      frame,
      {
        id: "details-tabs",
        label: "Details",
        items: tabs,
        value: shown,
        onValueChange: (value) => {
          tab = value
        },
        // `1` to `4` and a click open a tab: Tab moves between the panes, not the tabs.
        focusable: false,
      },
      (root) => Tabs.List(root, { ...area, rows: 1 }),
    )
    const body = { ...area, y: area.y + 2, rows: Math.max(0, area.rows - 2) }
    const object = store.object(selected)
    if (shown === "pods") {
      // The Status isn't drawn, so it has no focus to give the keys.
      hasFocus = false
      pods.draw(frame, body, store.podScopes(selected))
    } else {
      pods.stop()
      if (shown === "yaml" && object) {
        drawYaml(frame, body, object)
      } else {
        drawStatus(frame, body, details)
      }
    }
  }

  return {
    draw,
    open: (next) => {
      if (!tabs.some((candidate) => candidate.value === next)) {
        return false
      }
      tab = next
      return true
    },
    move: (to) => {
      if (fields.length === 0) {
        return false
      }
      const last = fields.length - 1
      const next = { previous: highlighted - 1, next: highlighted + 1, first: 0, last }[to]
      highlighted = Math.max(0, Math.min(last, next))
      reveal = true
      return true
    },
    scroll: (rows) => {
      if (shown !== "yaml") {
        return false
      }
      yamlOffset = Math.max(0, Math.min(yamlLimit, yamlOffset + rows))
      return true
    },
    tab: () => shown,
    focused: () => hasFocus,
    field: () => fields[highlighted] ?? null,
  }
}
