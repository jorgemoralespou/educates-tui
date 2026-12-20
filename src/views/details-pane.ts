import { drawBox, type Frame, type Rect, ScrollArea, type StyleInput, Tabs, text, type Theme, truncate, wrap } from "tui"
import type { AdminSecret } from "../actions/local-actions.ts"
import type { KubeObject } from "../sources/kube.ts"
import type { PhaseGroup } from "../store/phase.ts"
import { ACCESS_CODE, type Revealed, SECRET_MASK, samePath, withRevealed } from "../store/inline-secrets.ts"
import type { Health, InstallerCondition, InstallerStatus } from "../store/installer.ts"
import { HEALTH, type NodeDetails, type SessionCount, type Store } from "../store/store.ts"
import { NONE } from "../words.ts"
import { age } from "./age.ts"
import { createEventsTab } from "./events-tab.ts"
import { phaseStyle } from "./phase-style.ts"
import type { PodsTab } from "./pods-tab.ts"
import { fromColumn, sidewaysStep, widest, type Wrapping } from "./wrapping.ts"
import { yamlLines, yamlOf, yamlOfAll, yamlRows } from "./yaml.ts"

/** A tab of the details pane, by name. */
export type TabName = "status" | "events" | "pods" | "yaml"

/** The details pane's tabs. */
const TABS: readonly { value: TabName; label: string }[] = [
  { value: "status", label: "Status" },
  { value: "events", label: "Events" },
  { value: "pods", label: "Pods" },
  { value: "yaml", label: "YAML" },
]

/** Status and YAML: the tabs of a node with no Events or pods of its own. */
const STATUS_AND_YAML = TABS.filter((candidate) => candidate.value === "status" || candidate.value === "yaml")

/**
 * The tabs a node has: every tab on a portal, an environment or a session, Status and YAML on a
 * workshop, which has no Events tab and no pods, and only Status on a node without details.
 */
function tabsOf(details: NodeDetails | null) {
  if (!details) {
    return TABS.filter((candidate) => candidate.value === "status")
  }
  return details.kind === "Workshop" ? STATUS_AND_YAML : TABS
}

/** The strip's tabs: its Events are in the stream, and it has no pods of its own. */
const STRIP_TABS = STATUS_AND_YAML

/**
 * The id of the scroll area the Status and the YAML draw their body in: one id for both, so the
 * focus stays in the pane when one of them opens in place of the other.
 */
const BODY = "details-body"

/** One field of a Status: its label, and its value, which a copy takes whole. */
export interface StatusField {
  label: string
  /** One or more lines. */
  value: string
  /** The style of the value's first line, when it isn't the pane's own. */
  style?: StyleInput
  /** Whether it starts a section: its label is a heading, after an empty row. */
  heading?: boolean
  /** The Secret a copy reads the admin password from, in place of the value, which only masks it. */
  adminSecret?: AdminSecret
  /** Whether the value only masks a secret, so that a copy has nothing to take. */
  masked?: boolean
}

/**
 * One row of the Status as drawn: a field's label on its first row, and a line of its value. An
 * empty row before a heading belongs to no field, which its index of -1 says.
 */
interface StatusRow {
  field: number
  label: string
  line: string
  /** Whether the line is, or wraps, the value's first line. */
  first: boolean
}

/** Where a key moves the highlighted field. */
export type FieldMove = "previous" | "next" | "first" | "last"

/** The details of the node selected in the tree, in tabs, with the view state they keep. */
export interface DetailsPane {
  /**
   * Draws the pane in `rect`, its border included, for the node `selected` names. The Status
   * marks its highlighted field while the pane has the focus, or while `marked`, as while the
   * strip has the focus.
   */
  draw(frame: Frame, rect: Rect, selected: string, marked: boolean): void
  /** Opens the tab `tab` names; false when the pane has no such tab. */
  open(tab: TabName): boolean
  /**
   * Opens the tab `step` tabs on from the open one, among those of the node drawn last: the next
   * for 1 and the previous for -1, going round from either end.
   */
  cycle(step: number): boolean
  /** Moves the highlighted field; false when it can't move that way. */
  move(to: FieldMove): boolean
  /** Scrolls the YAML by `rows`, up when negative; false when the YAML tab isn't open. */
  scroll(rows: number): boolean
  /** Wraps or unwraps the open tab's long lines; false when it isn't one `w` wraps: the Events or the YAML. */
  toggleWrap(): boolean
  /** Whether the tab drawn last is one `w` unwrapped, which Left and Right scroll sideways. */
  unwrapped(): boolean
  /**
   * Scrolls the unwrapped tab sideways, half its width to the right for 1 and to the left for -1;
   * false when the open tab isn't unwrapped.
   */
  sideways(step: number): boolean
  /** The tab drawn last. */
  tab(): TabName
  /** The tabs of the node drawn last, in their order. */
  tabs(): TabName[]
  /** Whether the tab drawn last shows an age, which moves on with the clock: a session's Status, or the Pods tab. */
  showsAge(): boolean
  /** Whether the details pane has the focus: its Status, its Events, its Pods or its YAML. */
  focused(): boolean
  /** The highlighted field of the Status drawn last, or null when it has none: what a copy takes. */
  field(): StatusField | null
  /**
   * Asks to show the secrets `x` reveals on the node drawn last, and gives what shows them once
   * they are read: what it is given shows in place of their masks, unless the pane has masked
   * them or moved to another node since, and null shows nothing.
   */
  revealing(): (revealed: readonly Revealed[] | null) => void
  /** Masks the secrets shown or asked for; false when there were none. */
  mask(): boolean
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

function phaseField(theme: Theme, details: { phase: string | undefined; group: PhaseGroup }): StatusField {
  return { label: "Phase", value: shown(details.phase), style: phaseStyle(theme, details.group) }
}

/** A condition's field: its status and reason, its message, and when its status last changed. */
function conditionField(theme: Theme, condition: InstallerCondition): StatusField {
  const lines = [[condition.status ?? NONE, condition.reason].filter((part) => part !== undefined).join(" · ")]
  if (condition.message !== undefined && condition.message !== "") {
    lines.push(condition.message)
  }
  if (condition.lastTransitionTime !== undefined) {
    lines.push(`since ${condition.lastTransitionTime}`)
  }
  return { label: condition.type, value: lines.join("\n"), style: phaseStyle(theme, condition.group) }
}

/**
 * An installer resource's section: its kind as the heading, with its phase, then `own` fields,
 * its conditions and the fields `after`; only the heading, with "–", when the cluster holds none.
 */
function installerFields(
  theme: Theme,
  resource: InstallerStatus,
  own: StatusField[],
  after: StatusField[] = [],
): StatusField[] {
  const heading: StatusField = {
    label: resource.kind,
    value: shown(resource.phase),
    style: phaseStyle(theme, resource.group),
    heading: true,
  }
  if (!resource.object) {
    return [heading]
  }
  return [heading, ...own, ...resource.conditions.map((condition) => conditionField(theme, condition)), ...after]
}

/** The strip's Status fields: a section for each installer resource. */
function healthFields(theme: Theme, health: Health): StatusField[] {
  const [config, ...components] = health.resources
  const charts = health.charts.map(({ chart, version }) => `${chart} ${version}`).join("\n")
  const fields = config
    ? installerFields(
        theme,
        config,
        [{ label: "Mode", value: shown(health.mode) }],
        [{ label: "Bundled charts", value: shown(charts) }],
      )
    : []
  for (const component of components) {
    fields.push(
      ...installerFields(theme, component, [{ label: "Installed version", value: shown(component.installedVersion) }]),
    )
  }
  return fields
}

function messageField(details: { message: string | undefined }): StatusField {
  return { label: "Message", value: shown(details.message) }
}

/**
 * A portal's admin password, which the Status never shows: a fixed mask and the key that copies
 * it from the Secret the portal names.
 */
function adminPasswordField(
  portal: string,
  namespace: string | undefined,
  secret: string | undefined,
): StatusField {
  if (namespace === undefined || secret === undefined) {
    return { label: "Admin password", value: NONE }
  }
  return { label: "Admin password", value: `${SECRET_MASK}  y copies it`, adminSecret: { portal, namespace, name: secret } }
}

/**
 * A portal's event access code, which the Status shows masked, with the key that reveals it, or
 * as `revealed` holds it once `x` has read it.
 */
function accessCodeField(accessCode: boolean, revealed: readonly Revealed[]): StatusField {
  if (!accessCode) {
    return { label: "Access code", value: NONE }
  }
  const code = revealed.find((secret) => samePath(secret.path, ACCESS_CODE))?.value
  return code === undefined
    ? { label: "Access code", value: `${SECRET_MASK}  x reveals it`, masked: true }
    : { label: "Access code", value: code }
}

/** A list of names, one a line, or "–" when there are none. */
function names(values: readonly string[]) {
  return values.length > 0 ? values.join("\n") : NONE
}

/**
 * The Status fields of a node, by its kind. Each case reads the details it narrows to one kind:
 * natively, only a single kind's case narrows the union.
 */
function statusFields(theme: Theme, details: NodeDetails, revealed: readonly Revealed[]): StatusField[] {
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
        accessCodeField(details.accessCode, revealed),
        adminPasswordField(details.name, details.namespace, details.adminSecret),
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
      const fields: StatusField[] = [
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
function layOut(fields: readonly StatusField[], columns: number) {
  const labels = Math.max(0, ...fields.map((field) => field.label.length)) + 2
  const width = Math.max(1, columns - labels)
  const rows: StatusRow[] = []
  fields.forEach((field, at) => {
    if (field.heading && rows.length > 0) {
      rows.push({ field: -1, label: "", line: "", first: false })
    }
    const lines = field.value.split("\n").flatMap((line, index) => {
      const wrapped = wrap(line, width)
      return (wrapped.length > 0 ? wrapped : [""]).map((text): { text: string; first: boolean } => ({
        text,
        first: index === 0,
      }))
    })
    lines.forEach(({ text, first }, row) => rows.push({ field: at, label: row === 0 ? field.label : "", line: text, first }))
  })
  return { rows, labels }
}

/**
 * The details pane, its Pods tab drawn by `pods`, each of its tabs labelled with the key in `keys`
 * that opens it, and its YAML wrapped as `wrapping` says.
 */
export function createDetailsPane(
  store: Store,
  pods: PodsTab,
  keys: ReadonlyMap<TabName, string>,
  wrapping: Wrapping,
): DetailsPane {
  const events = createEventsTab(store, wrapping)
  let tab: TabName = "status"
  /** The tabs the node drawn last has, and the one it showed. */
  let tabs = tabsOf(null)
  let shownTab: TabName = "status"
  let offset = 0
  /** The first row of the YAML in view, and the last it can be, as drawn last. */
  let yamlOffset = 0
  let yamlLimit = 0
  /** While the YAML is unwrapped, its first column in view, the last it can be and its width, as drawn last. */
  let yamlColumn = 0
  let yamlColumnLimit = 0
  let yamlColumns = 0
  /** Whether the pane has the focus, in the tab it drew last: its Status, Events, Pods or YAML. */
  let hasFocus = false
  /** Whether the next draw gives the focus to the tab it opens: a tab opened while the pane had it. */
  let refocus = false
  /** Whether the tab drawn last shows an age. */
  let agesShown = false
  /** The node drawn last: another one starts at its first field, scrolled to the top. */
  let shownNode = ""
  /** The fields drawn last, and the index of the highlighted one. */
  let fields: StatusField[] = []
  let highlighted = 0
  /** Whether the next draw scrolls the highlighted field into view: after it moved. */
  let reveal = false
  /** The secrets `x` asked to show on the node drawn last, and once read, what they are. */
  let shownSecrets: { values: readonly Revealed[] } | null = null

  /** Scrolls so that every row of the highlighted field is in view, or its first when it's taller. */
  function revealHighlighted(rows: readonly StatusRow[], height: number) {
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

  /** Draws the Status of `shownFields`, or a hint when the node has none, its highlighted field marked while `marked` or focused. */
  function drawStatus(frame: Frame, area: Rect, shownFields: StatusField[] | null, marked: boolean) {
    const muted = frame.theme.muted
    fields = shownFields ?? []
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
        total: shownFields ? rows.length : 1,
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
          if (!shownFields) {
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
            if ((viewport.focused || marked) && row.field === highlighted) {
              const line = row.label.padEnd(labels) + row.line
              text(frame, x, y + at, line.padEnd(columns), frame.theme.highlight, viewport.rect)
              continue
            }
            text(frame, x, y + at, row.label, field.heading ? frame.theme.heading : muted, viewport.rect)
            const style = field.value === NONE ? muted : row.first ? field.style : undefined
            text(frame, x + labels, y + at, row.line, style, viewport.rect)
          }
        }),
    )
  }

  function drawYaml(frame: Frame, area: Rect, yaml: string) {
    // The last column is kept for the scroll bar, so the rows don't wrap again when it shows.
    const columns = area.columns - 1
    const unwrapped = !wrapping.yaml
    // Unwrapped, a line takes one row, from the column scrolled to and cut at the edge.
    const rows = unwrapped ? yamlLines(yaml) : yamlRows(yaml, columns)
    yamlLimit = Math.max(0, rows.length - area.rows)
    yamlColumns = columns
    yamlColumnLimit = unwrapped ? Math.max(0, widest(rows) - columns) : 0
    yamlColumn = Math.min(yamlColumn, yamlColumnLimit)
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
            const row = rows[first + at] ?? ""
            text(frame, x, y + at, unwrapped ? truncate(fromColumn(row, yamlColumn), columns) : row, undefined, viewport.rect)
          }
        }),
    )
  }

  /** The secrets `x` revealed on the node drawn last. */
  function revealed() {
    return shownSecrets?.values ?? []
  }

  /**
   * The YAML of the node `selected` names, with the secrets `x` revealed, or null when it has no
   * object: the strip's is its resources'.
   */
  function yamlFor(selected: string, health: Health | null) {
    if (health) {
      return yamlOfAll(health.resources.flatMap((resource) => (resource.object ? [resource.object] : [])))
    }
    const object = store.object(selected)
    return object ? yamlOf(withRevealed(object, revealed())) : null
  }

  function draw(frame: Frame, rect: Rect, selected: string, marked: boolean) {
    if (selected !== shownNode) {
      shownNode = selected
      highlighted = 0
      offset = 0
      yamlOffset = 0
      yamlColumn = 0
      // Another node masks what x revealed.
      shownSecrets = null
    }
    const strip = selected === HEALTH
    const details = strip ? null : store.details(selected)
    const health = strip ? store.health() : null
    tabs = strip ? STRIP_TABS : tabsOf(details)
    // A node without the open tab shows its first, and the open tab comes back with a node that has it.
    shownTab = tabs.some((candidate) => candidate.value === tab) ? tab : "status"
    const title = strip ? HEALTH : details ? `${details.kind} ${details.name}` : "Details"
    const inside = drawBox(frame.cells, rect, { title, style: frame.styles.style(frame.theme.muted) })
    const area = { ...inside, x: inside.x + 1, columns: Math.max(0, inside.columns - 2) }
    Tabs.Root(
      frame,
      {
        id: "details-tabs",
        label: "Details",
        items: tabs.map((candidate) => ({ value: candidate.value, label: labelled(candidate) })),
        value: shownTab,
        onValueChange: (value) => {
          tab = TABS.find((candidate) => candidate.value === value)?.value ?? tab
        },
        // `1` to `4` and a click open a tab: Tab moves between the panes, not the tabs.
        focusable: false,
      },
      (root) => Tabs.List(root, { ...area, rows: 1 }),
    )
    const body = { ...area, y: area.y + 2, rows: Math.max(0, area.rows - 2) }
    agesShown = shownTab === "pods" || (shownTab === "status" && details?.kind === "WorkshopSession")
    if (shownTab === "pods") {
      pods.draw(frame, body, store.podScopes(selected))
      hasFocus = refocused(frame, "pods") || pods.focused()
      return
    }
    pods.stop()
    if (shownTab === "events") {
      events.draw(frame, body, selected)
      hasFocus = refocused(frame, "events") || events.focused()
      return
    }
    const yaml = shownTab === "yaml" ? yamlFor(selected, health) : null
    if (yaml !== null) {
      drawYaml(frame, body, yaml)
    } else if (health) {
      drawStatus(frame, body, healthFields(frame.theme, health), marked)
    } else {
      drawStatus(frame, body, details ? statusFields(frame.theme, details, revealed()) : null, marked)
    }
    hasFocus = refocused(frame, BODY) || hasFocus
  }

  /** A tab's label, after the key that opens it. */
  function labelled(candidate: { value: TabName; label: string }) {
    const key = keys.get(candidate.value)
    return key === undefined ? candidate.label : `${key} ${candidate.label}`
  }

  /** Opens the tab `next`, keeping the focus in the pane when it has it. */
  function show(next: TabName) {
    refocus = hasFocus
    tab = next
  }

  /**
   * Gives the focus to the part `id` names, the tab just drawn, when that tab opened while the
   * pane had the focus: the Events and Pods tables are other parts than the Status's and the
   * YAML's body, which tui would otherwise leave without it. Says whether it gave it.
   */
  function refocused(frame: Frame, id: string) {
    if (!refocus) {
      return false
    }
    refocus = false
    return frame.focus(id)
  }

  return {
    draw,
    open: (next) => {
      if (!tabs.some((candidate) => candidate.value === next)) {
        return false
      }
      show(next)
      return true
    },
    cycle: (step) => {
      const at = tabs.findIndex((candidate) => candidate.value === shownTab)
      const next = tabs[(at + step + tabs.length) % tabs.length]
      if (!next) {
        return false
      }
      show(next.value)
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
      if (shownTab !== "yaml") {
        return false
      }
      yamlOffset = Math.max(0, Math.min(yamlLimit, yamlOffset + rows))
      return true
    },
    toggleWrap: () => {
      if (shownTab === "events") {
        events.toggleWrap()
        return true
      }
      if (shownTab !== "yaml") {
        return false
      }
      wrapping.yaml = !wrapping.yaml
      yamlColumn = 0
      return true
    },
    unwrapped: () => (shownTab === "events" && !wrapping.events) || (shownTab === "yaml" && !wrapping.yaml),
    sideways: (step) => {
      if (shownTab === "events" && !wrapping.events) {
        events.sideways(step)
        return true
      }
      if (shownTab !== "yaml" || wrapping.yaml) {
        return false
      }
      yamlColumn = Math.max(0, Math.min(yamlColumnLimit, yamlColumn + step * sidewaysStep(yamlColumns)))
      return true
    },
    tab: () => shownTab,
    tabs: () => tabs.map((candidate) => candidate.value),
    showsAge: () => agesShown,
    focused: () => hasFocus,
    field: () => fields[highlighted] ?? null,
    revealing: () => {
      const asked: { values: readonly Revealed[] } = { values: [] }
      shownSecrets = asked
      return (values) => {
        if (shownSecrets === asked) {
          shownSecrets = values === null ? null : { values }
        }
      }
    },
    mask: () => {
      const shown = shownSecrets !== null
      shownSecrets = null
      return shown
    },
  }
}
