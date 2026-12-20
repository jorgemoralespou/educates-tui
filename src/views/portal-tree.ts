import {
  definePrimitive,
  type Frame,
  type Key,
  mergeStyles,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
  text,
  Tree,
  type TreeItem,
  truncate,
  widthOf,
} from "tui"
import type { PhaseGroup } from "../store/phase.ts"
import {
  type EnvironmentNode,
  PORTALS_ROOT,
  type ResourceTree,
  type Store,
  WITHOUT_PORTAL,
  WORKSHOPS_ROOT,
} from "../store/store.ts"
import { NONE, plural } from "../words.ts"
import { phaseStyle } from "./phase-style.ts"

/** What the tree calls a node that isn't a resource: a root, or the group. Any other id is its own name. */
export function rootLabel(id: string) {
  switch (id) {
    case PORTALS_ROOT:
      return "Portals"
    case WITHOUT_PORTAL:
      return "Environments without a portal"
    case WORKSHOPS_ROOT:
      return "Workshops"
    default:
      return id
  }
}

/** What a row shows: a name in its phase group's colour, then muted details. */
interface Shown {
  name: string
  group?: PhaseGroup
  details: string
}

type TreePart = Parameters<Parameters<typeof Tree.Root>[2]>[0]

/** What the explorer's part is drawn with. */
interface ExplorerProps extends RootProps {
  /** Takes a key pressed while the explorer has the focus: true when it did something. */
  keys: (key: Key) => boolean
}

/**
 * The part that takes the explorer's focus, with the tree drawn inside it. tui's tree takes every
 * key it knows while it has the focus, Enter, Left and Right included, so the tree is drawn
 * without any: this part takes the keys, hands the tree those that move its highlight and leaves
 * the rest to the app's.
 */
const Explorer = definePrimitive({
  name: "explorer",
  state: (_context: PrimitiveContext<ExplorerProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => ({
    Root,
    Content: slot("content", { focusable: true, keys: (key, part) => part.props.keys(key) }),
  }),
})

/**
 * The keys the explorer leaves to the app's rather than hand them to the tree, which would
 * expand, collapse or select with them.
 */
const APP_KEYS = new Set(["enter", "left", "right"])

/** The explorer's tree, with the view state that keeps it in place while the store changes. */
export interface PortalTree {
  /**
   * Draws the tree in `rect`, its selected row marked as such unless `showSelection` is false,
   * as while the details pane shows the strip instead.
   */
  draw(frame: Frame, rect: Rect, showSelection: boolean): void
  /** Expands the selected node when it is collapsed and collapses it when it is expanded; false when it has no children. */
  toggle(): boolean
  /** Whether the tree has the focus. */
  focused(): boolean
  /** The id of the node the highlight is on: the selected node. */
  selected(): string
}

/**
 * An environment's sessions against its capacity, leaving out the counts that are 0 so the row
 * stays short: "1 allocated · 2 available of 5", or "0 of 5".
 */
function load(environment: EnvironmentNode) {
  const capacity = environment.capacity === undefined ? NONE : String(environment.capacity)
  const counts = [
    [environment.allocated, "allocated"],
    [environment.available, "available"],
    [environment.starting, "starting"],
  ] as const
  const shown = counts.filter(([count]) => count > 0).map(([count, noun]) => `${count} ${noun}`)
  return `${shown.length > 0 ? shown.join(" · ") : "0"} of ${capacity}`
}

/** The tree's items from the store's tree, what each row shows, and each node's parent. */
function build(tree: ResourceTree) {
  const shown = new Map<string, Shown>([
    [PORTALS_ROOT, { name: rootLabel(PORTALS_ROOT), details: "" }],
    [WORKSHOPS_ROOT, { name: rootLabel(WORKSHOPS_ROOT), details: "" }],
  ])
  const parents = new Map<string, string>()

  /** An environment's item, with its sessions, under the node `parent`. */
  function environmentItem(environment: EnvironmentNode, parent: string): TreeItem {
    shown.set(environment.id, {
      name: environment.name,
      group: environment.group,
      details: `${load(environment)}  ${environment.workshop}`,
    })
    parents.set(environment.id, parent)
    const sessions = environment.sessions.map((session): TreeItem => {
      shown.set(session.id, { name: session.name, group: session.group, details: "" })
      parents.set(session.id, environment.id)
      return { value: session.id, label: session.name }
    })
    return { value: environment.id, label: environment.name, children: sessions }
  }

  const portals = tree.portals.map((portal): TreeItem => {
    shown.set(portal.id, {
      name: portal.name,
      group: portal.group,
      details: plural(portal.environments.length, "environment"),
    })
    parents.set(portal.id, PORTALS_ROOT)
    const environments = portal.environments.map((environment) => environmentItem(environment, portal.id))
    return { value: portal.id, label: portal.name, children: environments }
  })
  // A workshop has no phase, so its name keeps the tree's own style.
  const workshops = tree.workshops.map((workshop): TreeItem => {
    shown.set(workshop.id, { name: workshop.name, details: workshop.title ?? "" })
    parents.set(workshop.id, WORKSHOPS_ROOT)
    return { value: workshop.id, label: workshop.name }
  })
  const items: TreeItem[] = [{ value: PORTALS_ROOT, label: rootLabel(PORTALS_ROOT), children: portals }]
  // The group is there only while it has an environment.
  if (tree.environmentsWithoutPortal.length > 0) {
    const label = rootLabel(WITHOUT_PORTAL)
    shown.set(WITHOUT_PORTAL, { name: label, details: "" })
    const environments = tree.environmentsWithoutPortal.map((environment) =>
      environmentItem(environment, WITHOUT_PORTAL),
    )
    items.push({ value: WITHOUT_PORTAL, label, children: environments })
  }
  items.push({ value: WORKSHOPS_ROOT, label: rootLabel(WORKSHOPS_ROOT), children: workshops })
  return { items, shown, parents }
}

/** A node's parents, the nearest first. */
function ancestorsOf(id: string, parents: ReadonlyMap<string, string>) {
  const ancestors: string[] = []
  for (let parent = parents.get(id); parent !== undefined; parent = parents.get(parent)) {
    ancestors.push(parent)
  }
  return ancestors
}

/**
 * Draws one row as tui's own tree item does, with the name in its phase group's colour, the
 * selected row in the plain style unless `showSelection`, and in the highlight while `focused`.
 */
function drawRow(item: TreePart, shown: Shown | undefined, showSelection: boolean, focused: boolean) {
  const row = item.api.row(item.value)
  if (!row || !shown) {
    return
  }
  const { expanded, collapsed } = item.glyphs
  const gap = " ".repeat(item.spacing.gap)
  // A click toggles a branch only on its marker, after the indent.
  const marker = row.hasChildren
    ? (row.expanded ? expanded : collapsed) + gap
    : " ".repeat(Math.max(widthOf(expanded), widthOf(collapsed))) + gap
  const { x, y, columns } = item.rect
  const current = item.api.current() === item.value
  const highlighted = current && showSelection
  // tui highlights the row the keys are on while its tree has the focus, which the explorer's part holds.
  const style = current && focused ? item.frame.styles.style(mergeStyles(item.theme.selected, item.theme.highlight)) : item.style
  // The selected row drawn as any other is.
  const rowStyle = current && !showSelection ? undefined : style
  const styled = (input: StyleInput) => (highlighted ? style : item.frame.styles.style(input))
  let at = text(item.frame, x, y, " ".repeat(row.depth * item.spacing.indent) + marker, rowStyle, item.rect)
  at = text(item.frame, at, y, shown.name, shown.group ? styled(phaseStyle(item.theme, shown.group)) : rowStyle, item.rect)
  if (shown.details !== "") {
    // What follows the name is cut with an ellipsis where the pane ends.
    const details = truncate(`  ${shown.details}`, Math.max(0, x + columns - at))
    at = text(item.frame, at, y, details, styled(item.theme.muted), item.rect)
  }
  if (at < x + columns) {
    text(item.frame, at, y, " ".repeat(x + columns - at), rowStyle, item.rect)
  }
}

export function createPortalTree(store: Store): PortalTree {
  let expanded: readonly string[] = [PORTALS_ROOT]
  let highlighted = PORTALS_ROOT
  /** The highlighted node's parents when it was last drawn: where the highlight goes if it goes. */
  let ancestors: readonly string[] = []
  /** The portals and the group drawn before: each opens the first time it appears. */
  const seen = new Set<string>()
  let hasFocus = false
  let navigate: (key: Key) => boolean = () => false
  let toggle: () => boolean = () => false

  function draw(frame: Frame, rect: Rect, showSelection: boolean) {
    if (store.install() === "not-installed") {
      // No tree is drawn, so it has no focus to give the keys.
      hasFocus = false
      text(frame, rect.x + 1, rect.y, "This context has no Educates 4 install.", frame.theme.warning, rect)
      text(frame, rect.x + 1, rect.y + 1, "The app looks for one every 30 seconds.", frame.theme.muted, rect)
      return
    }
    const tree = store.tree()
    const { items, shown, parents } = build(tree)
    const opening = [...tree.portals.map((portal) => portal.id), ...(shown.has(WITHOUT_PORTAL) ? [WITHOUT_PORTAL] : [])]
    const opened = opening.filter((id) => !seen.has(id))
    if (opened.length > 0) {
      opened.forEach((id) => seen.add(id))
      expanded = [...expanded, ...opened]
    }
    if (!shown.has(highlighted)) {
      highlighted = ancestors.find((id) => shown.has(id)) ?? PORTALS_ROOT
    }
    ancestors = ancestorsOf(highlighted, parents)

    Explorer.Root(
      frame,
      { id: "tree", label: "Explorer", autoFocus: true, keys: (key) => !APP_KEYS.has(key.name) && navigate(key) },
      (explorer) =>
        Explorer.Content(explorer, rect, (part) => {
          // tui calls `onFocus` only once the frame is drawn: what's drawn after the tree, the help
          // line, would show the focus a frame late.
          hasFocus = part.focused
          drawTree(frame, rect, items, shown, showSelection)
        }),
    )
  }

  function drawTree(
    frame: Frame,
    rect: Rect,
    items: TreeItem[],
    shown: ReadonlyMap<string, Shown>,
    showSelection: boolean,
  ) {
    Tree.Root(
      frame,
      {
        id: "tree-rows",
        label: "Explorer",
        items,
        expanded,
        onExpandedChange: (next) => {
          expanded = [...next]
        },
        highlighted,
        onHighlight: (value) => {
          highlighted = value
        },
        // The selected node is the highlighted one: a click chooses nothing else.
        value: highlighted,
        onValueChange: (value) => {
          highlighted = value
        },
        // The explorer's part takes the keys.
        focusable: false,
        // Letters are the app's keys, not a search of the tree.
        typeahead: false,
      },
      (root) => {
        navigate = (key) => root.api.navigate(key)
        toggle = () => {
          const at = root.api.current()
          return root.api.row(at)?.hasChildren === true && root.api.toggle(at)
        }
        Tree.Content(root, rect, (content) => {
          const all = content.api.rows()
          const offset = content.api.settle(content.rect.rows)
          for (let row = 0; row < content.rect.rows && offset + row < all.length; row++) {
            const entry = all[offset + row]
            if (entry) {
              const place = { x: content.rect.x, y: content.rect.y + row, columns: content.rect.columns, rows: 1 }
              // The tree marks its selected row whenever it has the focus.
              const marked = showSelection || hasFocus
              Tree.Item(content, place, (item) => drawRow(item, shown.get(item.value), marked, hasFocus), entry)
            }
          }
        })
      },
    )
  }

  return {
    draw,
    toggle: () => toggle(),
    focused: () => hasFocus,
    selected: () => highlighted,
  }
}
