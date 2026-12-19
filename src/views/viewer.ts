import {
  type AppOptions,
  center,
  createKeymap,
  defaultTheme,
  Dialog,
  drawBox,
  drawHelp,
  type Frame,
  type Key,
  type KeyHelpEntry,
  Listbox,
  split,
  text,
  truncate,
  widthOf,
} from "tui"
import { createLocalActions } from "../actions/local-actions.ts"
import type { ProcessRunner } from "../runner/process-runner.ts"
import type { Store } from "../store/store.ts"
import { createDetailsPane, type FieldMove, NONE } from "./details-pane.ts"
import { createPodsTab } from "./pods-tab.ts"
import { createPortalTree, type Direction } from "./portal-tree.ts"
import { createStreamPane } from "./stream-pane.ts"
import { drawStrip, STRIP } from "./strip.ts"

export interface ViewerOptions {
  runner: ProcessRunner
  /** The kube context in view. */
  context: string
  /** What the cluster holds: the views draw from its selectors. */
  store: Store
  /** Ends the app, once every subprocess is stopped. */
  quit: () => void
  /** Draws the app again: the store calls it on every change. */
  redraw: () => void
  /** The operating system, as `process.platform` names it, which picks the clipboard and open-URL commands. */
  platform?: string
}

/** The scope of the keys that work only while a dialog is open. */
const DIALOG = "dialog"
/** The scope of the keys that work while the tree has the focus. */
const TREE = "tree"
/** The scope of the keys that work while the details pane has the focus. */
const DETAILS = "details"
/** The scope of the keys that work while the Events tab's table has the focus. */
const EVENTS = "events"
/** The scope of the keys that work while the Pods tab's table has the focus. */
const PODS = "pods"
/** The scope of the keys that work while the details pane has the focus on its YAML tab. */
const YAML = "yaml"
/** The scope of the keys that work while the stream pane has the focus. */
const STREAM = "stream"

/** How the stream pane is shown: below the explorer, hidden, or in the explorer's place. */
type StreamMode = "shown" | "hidden" | "maximized"

const NOTHING_TO_COPY = "Nothing to copy here."
const NO_URL = "There is no URL to open here."

/** The tree's moves, by the action of the keys that stand for them. */
const MOVES = new Map<string, Direction>([
  ["up", "up"],
  ["down", "down"],
  ["expand", "right"],
  ["collapse", "left"],
])

/** The Events table's moves, by the action of the keys that stand for them. */
const EVENT_MOVES = new Map<string, "up" | "down">([
  ["previous-event", "up"],
  ["next-event", "down"],
])

/** The Pods table's moves, by the action of the keys that stand for them. */
const POD_MOVES = new Map<string, "up" | "down">([
  ["previous-pod", "up"],
  ["next-pod", "down"],
])

/** The moves of the details pane's highlighted field, by the action of the keys that stand for them. */
const FIELD_MOVES = new Map<string, FieldMove>([
  ["previous-field", "previous"],
  ["next-field", "next"],
  ["first-field", "first"],
  ["last-field", "last"],
])

/** The rows the YAML scrolls, by the action of the keys that stand for them. */
const SCROLLS = new Map<string, number>([
  ["scroll-up", -1],
  ["scroll-down", 1],
])

/** The rows the stream scrolls, by the action of the keys that stand for them. */
const STREAM_SCROLLS = new Map<string, number>([
  ["stream-up", -1],
  ["stream-down", 1],
])

const keymap = createKeymap([
  { keys: "?", action: "help", description: "help" },
  { keys: ["q", "ctrl+c"], action: "quit", description: "quit" },
  // tui moves the focus on Tab itself: this binding is there for the help.
  { keys: "tab", action: "next-pane", description: "next pane" },
  { keys: "1", action: "status", description: "Status tab" },
  { keys: "2", action: "events", description: "Events tab" },
  { keys: "3", action: "pods", description: "Pods tab" },
  { keys: "4", action: "yaml", description: "YAML tab" },
  { keys: "o", action: "open", description: "open URL" },
  { keys: "y", action: "copy", description: "copy" },
  { keys: "a", action: "hide-stream", description: "hide stream" },
  { keys: "m", action: "maximize-stream", description: "maximize stream" },
  // The tree takes the arrows itself; the letters reach the app, which moves the tree with them.
  { keys: ["up", "k"], action: "up", description: "move up", scope: TREE },
  { keys: ["down", "j"], action: "down", description: "move down", scope: TREE },
  { keys: ["right", "l"], action: "expand", description: "expand", scope: TREE },
  { keys: ["left", "h"], action: "collapse", description: "collapse", scope: TREE },
  { keys: ["up", "k"], action: "previous-field", description: "previous field", scope: DETAILS },
  { keys: ["down", "j"], action: "next-field", description: "next field", scope: DETAILS },
  { keys: "home", action: "first-field", description: "first field", scope: DETAILS },
  { keys: "end", action: "last-field", description: "last field", scope: DETAILS },
  // The tables take the arrows themselves; the letters reach the app, which moves the tables with them.
  { keys: ["up", "k"], action: "previous-event", description: "previous event", scope: EVENTS },
  { keys: ["down", "j"], action: "next-event", description: "next event", scope: EVENTS },
  { keys: ["up", "k"], action: "previous-pod", description: "previous pod", scope: PODS },
  { keys: ["down", "j"], action: "next-pod", description: "next pod", scope: PODS },
  // The YAML's viewport takes the arrows itself; the letters reach the app, which scrolls it.
  { keys: ["up", "k"], action: "scroll-up", description: "scroll up", scope: YAML },
  { keys: ["down", "j"], action: "scroll-down", description: "scroll down", scope: YAML },
  // The stream's viewport takes the arrows itself; the letters reach the app, which scrolls it.
  { keys: ["up", "k"], action: "stream-up", description: "scroll up", scope: STREAM },
  { keys: ["down", "j"], action: "stream-down", description: "scroll down", scope: STREAM },
  { keys: "escape", action: "close", description: "close", scope: DIALOG },
])

/**
 * The help line names the focused pane's keys, then the keys that work everywhere, each action
 * by its shortest key, so `k` rather than `up`; the full help lists them all.
 */
function helpLine(entries: readonly KeyHelpEntry[]): KeyHelpEntry[] {
  const ordered = [
    ...entries.filter((entry) => entry.scope !== undefined),
    ...entries.filter((entry) => entry.scope === undefined),
  ]
  return ordered.map((entry) => ({
    ...entry,
    keys: entry.keys.reduce<string[]>((shortest, key) => {
      const [kept] = shortest
      return kept === undefined || widthOf(key) < widthOf(kept) ? [key] : shortest
    }, []),
  }))
}

/** The full help's rows: every key of an action, then what it does. */
function helpRows(entries: readonly KeyHelpEntry[]) {
  const keys = entries.map((entry) => entry.keys.join(", "))
  const width = Math.max(...keys.map((label) => widthOf(label)))
  return entries.map((entry, at) => {
    const label = keys[at] ?? ""
    return {
      value: entry.action,
      label: `${label}${" ".repeat(width - widthOf(label))}  ${entry.description}`,
    }
  })
}

/** The app: what `runApp` or `createTestApp` runs. */
export function createViewer(options: ViewerOptions): AppOptions {
  let helpOpen = false
  /** Whether the details pane shows the strip: from when the strip takes the focus until the tree does. */
  let stripSelected = false
  let streamMode: StreamMode = "shown"
  const tree = createPortalTree(options.store)
  const pods = createPodsTab(options)
  const details = createDetailsPane(options.store, pods)
  const stream = createStreamPane(options.store)
  const actions = createLocalActions({
    runner: options.runner,
    context: options.context,
    platform: options.platform ?? process.platform,
  })
  /** What the last copy or open said, which the help line shows in place of the keys until the next key. */
  let message = ""
  options.store.listen(() => options.redraw())

  /** The id of the node the details pane shows: the strip's, or the one selected in the tree. */
  function selectedNode() {
    return stripSelected ? STRIP : tree.selected()
  }

  /**
   * Shows what an action says once it is done. A command that can't start says nothing more: the
   * error may name what it was given.
   */
  function report(done: Promise<string>) {
    void done
      .catch(() => "Couldn't start the command.")
      .then((said) => {
        message = said
        options.redraw()
      })
  }

  /** Says `said` in the help line. */
  function say(said: string) {
    message = said
  }

  /** The URL of the node `id` names: a portal's or a session's, or a workshop's `spec.url`. */
  function urlOf(id: string) {
    const node = options.store.details(id)
    // Natively, only a single kind's case narrows the union.
    switch (node?.kind) {
      case "TrainingPortal":
        return node.url
      case "WorkshopSession":
        return node.url
      case "Workshop":
        return node.url
      default:
        return undefined
    }
  }

  /** Opens the selected node's URL in the browser. */
  function open() {
    const url = urlOf(selectedNode())
    if (url === undefined || url === "") {
      say(NO_URL)
    } else {
      report(actions.open(url))
    }
  }

  /** Copies the highlighted field of the Status while it has the focus, or the selected node's name. */
  function copy() {
    // The details pane's scope is its Status's: the Events, Pods and YAML tabs have their own.
    const field = focusedScope() === DETAILS ? details.field() : null
    if (field) {
      if (field.adminSecret) {
        report(actions.copyAdminPassword(field.adminSecret))
      } else if (field.value === NONE) {
        say(NOTHING_TO_COPY)
      } else {
        report(actions.copy(field.value, field.label))
      }
      return
    }
    // A resource's id is its kind and name; a root's and the strip's have no name.
    const [, name] = selectedNode().split("/")
    if (name === undefined) {
      say(NOTHING_TO_COPY)
    } else {
      report(actions.copy(name, name))
    }
  }

  /** Runs the action a key stands for; false when it has none here. */
  function act(action: string | null, key: Key): boolean {
    const move = action === null ? undefined : MOVES.get(action)
    if (move) {
      return tree.move(key, move)
    }
    const eventMove = action === null ? undefined : EVENT_MOVES.get(action)
    if (eventMove) {
      return details.moveEvent(key, eventMove)
    }
    const podMove = action === null ? undefined : POD_MOVES.get(action)
    if (podMove) {
      return pods.move(key, podMove)
    }
    const fieldMove = action === null ? undefined : FIELD_MOVES.get(action)
    if (fieldMove) {
      return details.move(fieldMove)
    }
    const scroll = action === null ? undefined : SCROLLS.get(action)
    if (scroll) {
      return details.scroll(scroll)
    }
    const streamScroll = action === null ? undefined : STREAM_SCROLLS.get(action)
    if (streamScroll) {
      return stream.scroll(streamScroll)
    }
    if (action === "status" || action === "events" || action === "pods" || action === "yaml") {
      return details.open(action)
    }
    if (action === "open") {
      open()
    } else if (action === "copy") {
      copy()
    } else if (action === "hide-stream") {
      streamMode = streamMode === "hidden" ? "shown" : "hidden"
    } else if (action === "maximize-stream") {
      streamMode = streamMode === "maximized" ? "shown" : "maximized"
    } else if (action === "help") {
      helpOpen = !helpOpen
    } else if (action === "quit") {
      // A pod watch waiting to try again would start once more after the runner stopped it.
      pods.end()
      options.runner.stopAll()
      options.quit()
    } else {
      return false
    }
    return true
  }

  /** The scope of the focused pane's keys, if a pane has the focus. Only a pane drawn can have it. */
  function focusedScope() {
    if (streamMode !== "maximized") {
      if (tree.focused()) {
        return TREE
      }
      if (pods.focused()) {
        return PODS
      }
      if (details.focused()) {
        const tab = details.tab()
        return tab === "yaml" ? YAML : tab === "events" ? EVENTS : DETAILS
      }
    }
    return streamMode !== "hidden" && stream.focused() ? STREAM : undefined
  }

  function drawFullHelp(frame: Frame) {
    const rows = helpRows(keymap.help([DIALOG, TREE, DETAILS, EVENTS, PODS, YAML, STREAM]))
    // The border, the dialog's padding and the list's marker take eight columns around a row.
    const width = Math.max(...rows.map((row) => widthOf(row.label))) + 8
    Dialog.Root(
      frame,
      {
        id: "help",
        title: "Keys",
        open: helpOpen,
        onOpenChange: (open) => (helpOpen = open),
        // Escape is left to the dialog, which closes on it.
        keys: (key: Key) => act(keymap.handle(key, DIALOG), key),
      },
      (root) =>
        Dialog.Content(root, center(frame.rect, Math.min(width, frame.rect.columns - 2), rows.length + 2), (content) =>
          Listbox.Root(frame, { id: "help-keys", label: "Keys", items: rows }, (list) =>
            Listbox.Content(list, content.rect),
          ),
        ),
    )
  }

  function view(frame: Frame) {
    const shown = streamMode === "shown"
    const rows = split(frame.rect, "rows", shown ? [1, { grow: 1 }, { percent: 30, min: 6 }, 1] : [1, { grow: 1 }, 1])
    const [strip, body] = rows
    const help = rows[rows.length - 1]
    // A maximized stream takes the explorer's place.
    const explorer = streamMode === "maximized" ? undefined : body
    const streamPane = shown ? rows[2] : streamMode === "maximized" ? body : undefined
    if (!strip || !body || !help) {
      return
    }
    const muted = frame.styles.style(frame.theme.muted)
    if (drawStrip(frame, strip, options.context, options.store)) {
      stripSelected = true
    }
    if (!explorer) {
      // The details pane isn't drawn, so its Pods tab has nothing to watch for.
      pods.stop()
    } else if (options.store.install() === "not-installed") {
      // Without an Educates 4 install there is nothing to detail: the tree's message takes the explorer.
      tree.draw(frame, drawBox(frame.cells, explorer, { title: "Explorer", style: muted }))
      pods.stop()
    } else {
      const [treePane, detailsPane] = split(explorer, "columns", [{ percent: 40, min: 30 }, { grow: 1 }])
      if (treePane && detailsPane) {
        tree.draw(frame, drawBox(frame.cells, treePane, { title: "Explorer", style: muted }))
        if (tree.focused()) {
          stripSelected = false
        }
        details.draw(frame, detailsPane, selectedNode())
      }
    }
    if (streamPane) {
      stream.draw(frame, streamPane, streamMode === "maximized")
    }
    const helpRect = { ...help, x: help.x + 1, columns: help.columns - 2 }
    if (message !== "") {
      text(frame, helpRect.x, helpRect.y, truncate(message, helpRect.columns), undefined, helpRect)
    } else {
      drawHelp(frame, helpRect, helpLine(keymap.help(focusedScope())))
    }
    drawFullHelp(frame)
  }

  return {
    view,
    keys: (key) => {
      message = ""
      return act(keymap.handle(key, focusedScope()), key)
    },
    // The terminal's own palette, through the default theme.
    theme: defaultTheme,
    // Clicks and the wheel, without a redraw for every move of the pointer.
    mouse: { motion: false },
  }
}
