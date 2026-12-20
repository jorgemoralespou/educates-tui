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
  ScrollArea,
  split,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui"
import { createLocalActions } from "../actions/local-actions.ts"
import { listContexts } from "../launch.ts"
import type { ProcessRunner } from "../runner/process-runner.ts"
import type { Sources } from "../sources/sources.ts"
import { REVEALED_SECRETS, secretNames, setsSecret } from "../store/inline-secrets.ts"
import { splitNodeId } from "../store/node-id.ts"
import { HEALTH, type Store } from "../store/store.ts"
import { NONE } from "../words.ts"
import { createDetailsPane, type FieldMove, type TabName } from "./details-pane.ts"
import { createPodsTab } from "./pods-tab.ts"
import { createPortalTree } from "./portal-tree.ts"
import { createStreamPane } from "./stream-pane.ts"
import { drawStrip } from "./strip.ts"
import { startWrapped } from "./wrapping.ts"

export interface ViewerOptions {
  runner: ProcessRunner
  /** The kube context the app launched on. */
  context: string
  /** What the cluster holds: the views draw from its selectors. */
  store: Store
  /**
   * The sources watching the context in view into the store, started before the viewer: a
   * context switch moves them to the new context. Without them a switch moves only the views.
   */
  sources?: Sources
  /** Ends the app, once every subprocess is stopped. */
  quit: () => void
  /** Draws the app again: the store calls it on every change. */
  redraw: () => void
  /** The operating system, as `process.platform` names it, which picks the clipboard and open-URL commands. */
  platform?: string
}

/** The scope of the keys that work only while a dialog is open. */
const DIALOG = "dialog"
/** The scope of the keys that work only while the context picker is open, with the dialog's. */
const PICKER = "picker"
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
/** The scope of the keys that cycle the details pane's tabs: while the tree, the details pane or the strip has the focus. */
const TABS = "tabs"
/** The scope of the keys of the views that wrap long lines: the Events tab, the YAML tab and the stream. */
const WRAP = "wrap"
/** The scope of the keys that scroll an unwrapped view sideways, in the place of the tabs' keys. */
const SIDEWAYS = "sideways"
/** The scope of `x`, while the focused Status or YAML shows a secret it reveals. */
const REVEAL = "reveal"
/** The scope of the keys that work while the stream pane has the focus. */
const STREAM = "stream"
/** The scope of the keys that work while the stream's filter input has the focus. */
const FILTER = "filter"

/** How the stream pane is shown: below the explorer, hidden, or in the explorer's place. */
type StreamMode = "shown" | "hidden" | "maximized"

const NOTHING_TO_COPY = "Nothing to copy here."
const NO_URL = "There is no URL to open here."

/** How long the help line shows what a copy or an open said, in milliseconds. */
const MESSAGE_MS = 3000

/** The moves of the details pane's highlighted field, by the action of the keys that stand for them. */
const FIELD_MOVES = new Map<string, FieldMove>([
  ["previous-field", "previous"],
  ["next-field", "next"],
  ["first-field", "first"],
  ["last-field", "last"],
])

/** The details pane's tabs, by the action of the keys that open them. */
const TAB_KEYS = new Map<string, TabName>([
  ["status", "status"],
  ["events", "events"],
  ["pods", "pods"],
  ["yaml", "yaml"],
])

/** The rows the YAML scrolls, by the action of the keys that stand for them: as far as it goes to its top or bottom. */
const SCROLLS = new Map<string, number>([
  ["scroll-up", -1],
  ["scroll-down", 1],
  ["scroll-top", -Infinity],
  ["scroll-bottom", Infinity],
])

/** The actions of Home and End: to the Status's first and last field, and to the YAML's top and bottom. */
const HOME_AND_END = new Set(["first-field", "last-field", "scroll-top", "scroll-bottom"])

/** The tabs Left and Right move to, by the action of the keys: the previous one or the next. */
const TAB_STEPS = new Map<string, number>([
  ["previous-tab", -1],
  ["next-tab", 1],
])

/** The way Left and Right scroll an unwrapped view, by the action of the keys: left or right. */
const SIDEWAYS_STEPS = new Map<string, number>([
  ["scroll-left", -1],
  ["scroll-right", 1],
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
  { keys: "c", action: "contexts", description: "switch context" },
  { keys: "o", action: "open", description: "open URL" },
  { keys: "y", action: "copy", description: "copy" },
  { keys: "a", action: "hide-stream", description: "hide stream" },
  { keys: "m", action: "maximize-stream", description: "maximize stream" },
  { keys: "/", action: "filter-stream", description: "filter stream" },
  { keys: "f", action: "follow", description: "follow node" },
  // The tree moves its highlight with Up and Down itself: those bindings are there for the help.
  // The explorer leaves Enter to the app, which expands or collapses the selected node with it.
  { keys: "up", action: "up", description: "move up", scope: TREE },
  { keys: "down", action: "down", description: "move down", scope: TREE },
  { keys: "enter", action: "toggle", description: "expand or collapse", scope: TREE },
  // The Status's viewport leaves the arrows to the app, which moves the highlighted field with
  // them, as it does while the strip, which takes no keys, has the focus.
  { keys: "up", action: "previous-field", description: "previous field", scope: DETAILS },
  { keys: "down", action: "next-field", description: "next field", scope: DETAILS },
  { keys: "home", action: "first-field", description: "first field", scope: DETAILS },
  { keys: "end", action: "last-field", description: "last field", scope: DETAILS },
  // The tables and the viewports move with the arrows themselves: these bindings are there for the help.
  { keys: "up", action: "previous-event", description: "previous event", scope: EVENTS },
  { keys: "down", action: "next-event", description: "next event", scope: EVENTS },
  { keys: "up", action: "previous-pod", description: "previous pod", scope: PODS },
  { keys: "down", action: "next-pod", description: "next pod", scope: PODS },
  // The YAML's viewport scrolls with the arrows, Home and End itself while it has the focus; while
  // the strip has it, the app scrolls the YAML with them.
  { keys: "up", action: "scroll-up", description: "scroll up", scope: YAML },
  { keys: "down", action: "scroll-down", description: "scroll down", scope: YAML },
  { keys: "home", action: "scroll-top", description: "scroll to the top", scope: YAML },
  { keys: "end", action: "scroll-bottom", description: "scroll to the bottom", scope: YAML },
  { keys: "up", action: "stream-up", description: "scroll up", scope: STREAM },
  { keys: "down", action: "stream-down", description: "scroll down", scope: STREAM },
  // The explorer leaves Left and Right to the app, and the strip, the Status, the tables and the
  // YAML don't take them.
  { keys: "left", action: "previous-tab", description: "previous tab", scope: TABS },
  { keys: "right", action: "next-tab", description: "next tab", scope: TABS },
  { keys: "w", action: "wrap", description: "wrap or unwrap long lines", scope: WRAP },
  { keys: "x", action: "reveal", description: "reveal or mask an access code, password or token", scope: REVEAL },
  // While the focused view is unwrapped, this scope takes the tabs' place: Left and Right scroll it.
  { keys: "left", action: "scroll-left", description: "scroll an unwrapped view left", scope: SIDEWAYS },
  { keys: "right", action: "scroll-right", description: "scroll an unwrapped view right", scope: SIDEWAYS },
  // The filter's input takes Enter, and its layer Escape: these are here for the help.
  { keys: "enter", action: "keep-filter", description: "keep filter", scope: FILTER },
  { keys: "escape", action: "clear-filter", description: "clear filter", scope: FILTER },
  // The picker sees each key before its list does, and leaves the arrows to it: these two are for the help.
  { keys: "up", action: "previous-context", description: "previous context", scope: PICKER },
  { keys: "down", action: "next-context", description: "next context", scope: PICKER },
  { keys: "enter", action: "choose-context", description: "switch to it", scope: PICKER },
  { keys: "escape", action: "close", description: "close", scope: DIALOG },
])

/**
 * An entry of the help line: the actions whose keys it names as one, and what it calls them. The
 * stream's own keys work everywhere but show only while the stream has the focus, and the keys
 * that act on the selected node show except while the stream has it.
 */
interface LineEntry {
  actions: readonly string[]
  words: string
  only?: "stream" | "node"
}

/**
 * The help line's entries, in its order: the context picker's or the filter's keys while one is
 * open, the focused pane's, the stream's, those that act on the selected node, then `c`, `?` and
 * `q`. Each names its actions' keys and what they do in short; the full help gives each key its
 * own row and its whole description.
 */
const HELP_LINE: readonly LineEntry[] = [
  { actions: ["previous-context", "next-context"], words: "move" },
  { actions: ["choose-context"], words: "switch to it" },
  { actions: ["close"], words: "close" },
  { actions: ["keep-filter"], words: "keep filter" },
  { actions: ["clear-filter"], words: "clear filter" },
  { actions: ["up", "down"], words: "move" },
  { actions: ["toggle"], words: "expand" },
  { actions: ["previous-field", "next-field"], words: "field" },
  { actions: ["first-field", "last-field"], words: "first/last" },
  { actions: ["previous-event", "next-event"], words: "move" },
  { actions: ["previous-pod", "next-pod"], words: "move" },
  { actions: ["scroll-up", "scroll-down"], words: "scroll" },
  { actions: ["stream-up", "stream-down"], words: "scroll" },
  { actions: ["scroll-left", "scroll-right"], words: "scroll" },
  { actions: ["scroll-top", "scroll-bottom"], words: "top/bottom" },
  { actions: ["wrap"], words: "wrap" },
  { actions: ["filter-stream"], words: "filter", only: "stream" },
  { actions: ["follow"], words: "follow", only: "stream" },
  { actions: ["maximize-stream"], words: "maximize", only: "stream" },
  { actions: ["hide-stream"], words: "hide", only: "stream" },
  { actions: ["previous-tab", "next-tab"], words: "tab" },
  { actions: [...TAB_KEYS.keys()], words: "tab", only: "node" },
  { actions: ["open"], words: "open", only: "node" },
  { actions: ["copy"], words: "copy", only: "node" },
  { actions: ["reveal"], words: "reveal", only: "node" },
  { actions: ["contexts"], words: "context" },
  { actions: ["help"], words: "keys" },
  { actions: ["quit"], words: "quit" },
]

/** The arrows' glyphs, which the help line sets side by side as one key: `↑↓` for Up and Down. */
const ARROWS = new Map([
  ["up", "↑"],
  ["down", "↓"],
  ["left", "←"],
  ["right", "→"],
])

/** A key of several, the shortest: `q` rather than `ctrl+c`. */
function shortestKey(keys: readonly string[]) {
  return keys.reduce<string | undefined>(
    (kept, key) => (kept === undefined || widthOf(key) < widthOf(kept) ? key : kept),
    undefined,
  )
}

/** Whether every key of `keys` is an arrow. */
function arrows(keys: readonly string[]) {
  return keys.every((key) => ARROWS.has(key))
}

/**
 * The keys of an entry's actions as one: the arrows' glyphs side by side, a run of three tab keys
 * or more as `1-4`, and the rest between slashes, as `1/4` and `home/end`.
 */
function joinKeys(keys: readonly string[]) {
  if (arrows(keys)) {
    return keys.map((key) => ARROWS.get(key) ?? "").join("")
  }
  const run = keys.length > 2 && keys.every((key, at) => at === 0 || Number(key) === Number(keys[at - 1]) + 1)
  return run ? `${keys[0]}-${keys[keys.length - 1]}` : keys.join("/")
}

/**
 * The help line for the keys `active` lists, in short: the entries whose keys work, the stream's
 * only while `stream`, the stream having the focus, and the selected node's only while it hasn't.
 * An entry of several keys shows while two of them or more work, as the tab keys of a node with
 * fewer than four tabs do, and one tab has none to switch to. Arrows next to arrows that do the
 * same go together, as `↑↓←→ scroll`.
 */
function helpLine(active: readonly KeyHelpEntry[], stream: boolean): KeyHelpEntry[] {
  const keys = new Map<string, string>()
  for (const entry of active) {
    const key = shortestKey(entry.keys)
    if (key !== undefined) {
      keys.set(entry.action, key)
    }
  }
  const shown: { actions: string[]; keys: string[]; words: string }[] = []
  for (const entry of HELP_LINE) {
    if ((entry.only === "stream" && !stream) || (entry.only === "node" && stream)) {
      continue
    }
    const working = entry.actions.flatMap((action) => {
      const key = keys.get(action)
      return key === undefined ? [] : [key]
    })
    if (working.length < Math.min(2, entry.actions.length)) {
      continue
    }
    const last = shown[shown.length - 1]
    if (last && last.words === entry.words && arrows(last.keys) && arrows(working)) {
      last.actions.push(...entry.actions)
      last.keys.push(...working)
    } else {
      shown.push({ actions: [...entry.actions], keys: working, words: entry.words })
    }
  }
  return shown.map((entry): KeyHelpEntry => ({
    action: entry.actions.join(" "),
    keys: [joinKeys(entry.keys)],
    description: entry.words,
  }))
}

/** The key that opens each of the details pane's tabs, which the tab row shows on the tab. */
function tabKeys() {
  const keys = new Map<TabName, string>()
  for (const entry of keymap.help()) {
    const tab = TAB_KEYS.get(entry.action)
    const key = entry.keys[0]
    if (tab && key !== undefined) {
      keys.set(tab, key)
    }
  }
  return keys
}

/** The full help's rows: every key of an action, then what it does. */
function helpRows(entries: readonly KeyHelpEntry[]) {
  const keys = entries.map((entry) => entry.keys.join(", "))
  const width = Math.max(...keys.map((label) => widthOf(label)))
  return entries.map((entry, at) => {
    const label = keys[at] ?? ""
    return `${label}${" ".repeat(width - widthOf(label))}  ${entry.description}`
  })
}

/** The context picker's state. */
interface Picker {
  open: boolean
  /** The kubeconfig's contexts, or undefined while they are read. */
  contexts: string[] | undefined
  /** Why kubectl can't list them, or "". */
  error: string
  /** The context the highlight is on. */
  highlighted: string
}

/** The app: what `runApp` or `createTestApp` runs. */
export function createViewer(options: ViewerOptions): AppOptions {
  let helpOpen = false
  /** Whether the details pane shows the strip: from when the strip takes the focus until the tree does. */
  let stripSelected = false
  /** Whether the strip has the focus, as drawn last: the keys of the details pane's open tab then act on it. */
  let stripFocused = false
  /** Whether the details pane was drawn in the last frame, whose tabs the keys `1` to `4` open. */
  let detailsDrawn = false
  let streamMode: StreamMode = "shown"
  /** The kube context in view. */
  let context = options.context
  const platform = options.platform ?? process.platform
  /** Which views wrap their long lines: a context switch keeps the choice. */
  const wrapping = startWrapped()
  /** The views and the actions on the context `on`, each as it starts: a context switch makes them anew. */
  function viewsOn(on: string) {
    const pods = createPodsTab({ runner: options.runner, context: on, redraw: options.redraw })
    return {
      tree: createPortalTree(options.store),
      pods,
      details: createDetailsPane(options.store, pods, tabKeys(), wrapping),
      stream: createStreamPane(options.store, wrapping),
      actions: createLocalActions({ runner: options.runner, context: on, platform }),
    }
  }
  let views = viewsOn(context)
  let picker: Picker = { open: false, contexts: undefined, error: "", highlighted: "" }
  /** How many times the picker has read the contexts: only the newest read fills it. */
  let reads = 0
  /** The redraw due at the next whole second while an age is shown, so that it moves on. */
  let ageTick: ReturnType<typeof setTimeout> | undefined
  /**
   * What the last copy or open said, which the help line shows in place of the keys for
   * `MESSAGE_MS`, or until the next key the app takes, whichever comes first.
   */
  let message = ""
  /** The redraw that clears the message once its time is up, while one is shown. */
  let messageTimer: ReturnType<typeof setTimeout> | undefined
  options.store.listen(() => options.redraw())

  /** Takes the message off the help line, and the timer that would have. */
  function clearMessage() {
    message = ""
    clearTimeout(messageTimer)
    messageTimer = undefined
  }

  /** The id of the node the details pane shows: the strip's, or the one selected in the tree. */
  function selectedNode() {
    return stripSelected ? HEALTH : views.tree.selected()
  }

  /**
   * Shows what an action says once it is done, unless the context has changed since. A command
   * that can't start says nothing more: the error may name what it was given.
   */
  function report(done: Promise<string>) {
    const started = views.actions
    void done
      .catch(() => "Couldn't start the command.")
      .then((said) => {
        if (views.actions === started) {
          say(said)
          options.redraw()
        }
      })
  }

  /** Says `said` in the help line for `MESSAGE_MS`, starting the time over for each new message. */
  function say(said: string) {
    clearMessage()
    message = said
    messageTimer = setTimeout(() => {
      clearMessage()
      options.redraw()
    }, MESSAGE_MS)
    // It keeps nothing running on its own: the app's input does that.
    messageTimer.unref()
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
      report(views.actions.open(url))
    }
  }

  /** Copies the highlighted field of the Status while it has the focus, or the selected node's name. */
  function copy() {
    // The details pane's scope is its Status's: the Events, Pods and YAML tabs have their own.
    const field = focusedScope() === DETAILS ? views.details.field() : null
    if (field) {
      if (field.adminSecret) {
        report(views.actions.copyAdminPassword(field.adminSecret))
      } else if (field.value === NONE || field.masked) {
        say(NOTHING_TO_COPY)
      } else {
        report(views.actions.copy(field.value, field.label))
      }
      return
    }
    // A root and the strip have no name to copy.
    const parts = splitNodeId(selectedNode())
    if (parts) {
      report(views.actions.copy(parts.name, parts.name))
    } else {
      say(NOTHING_TO_COPY)
    }
  }

  /**
   * What `x` reveals on the node the details pane shows, in the tab that has the focus: a
   * portal's access code on its Status or YAML, and an environment's or a session's passwords
   * and request token in its YAML, those it sets. Null when it reveals nothing there.
   */
  function revealTarget(scope: string | undefined) {
    // The strip's node has no kind and no object.
    const parts = splitNodeId(selectedNode())
    const object = options.store.object(selectedNode())
    if (!parts || !object || !(scope === YAML || (scope === DETAILS && parts.kind === "TrainingPortal"))) {
      return null
    }
    const paths = (REVEALED_SECRETS.get(parts.kind) ?? []).filter((path) => setsSecret(object, path))
    return paths.length > 0 ? { kind: parts.kind, name: parts.name, paths } : null
  }

  /**
   * Masks the secrets `x` revealed on the node the details pane shows, or reads them from the
   * cluster and shows them in place of their masks. What is read never reaches the store, the
   * stream or a message: a read that fails says so in a fixed message.
   */
  function toggleReveal() {
    if (views.details.mask()) {
      return true
    }
    const target = revealTarget(focusedScope())
    if (!target) {
      return false
    }
    const show = views.details.revealing()
    const started = views
    void started.actions
      .readSecrets(target.kind, target.name, target.paths)
      .catch(() => null)
      .then((secrets) => {
        // A read stopped by a context switch shows nothing.
        if (views !== started) {
          return
        }
        show(secrets)
        if (secrets === null) {
          say(`Couldn't read ${secretNames(target.paths)} of ${target.name}.`)
        }
        options.redraw()
      })
    return true
  }

  /** Opens the context picker on the context in view, and reads the kubeconfig's contexts for it. */
  function openPicker() {
    const read = ++reads
    helpOpen = false
    picker = { open: true, contexts: undefined, error: "", highlighted: context }
    void listContexts(options.runner)
      .catch(() => ({ contexts: [], error: "Couldn't start kubectl." }))
      .then((listed) => {
        if (read === reads && picker.open) {
          picker.contexts = listed.contexts
          picker.error = listed.error
          options.redraw()
        }
      })
  }

  /**
   * Moves the whole app to the context `next`: every watch on the one in view stops, the store
   * and the views start over, and the watches start again on `next`. The kubeconfig stays as it
   * is: only the `--context` of each kubectl call changes.
   */
  function choose(next: string) {
    picker.open = false
    if (next === context) {
      return
    }
    // The Pods tab's watches stop as the sources' do, before any starts on `next`.
    views.pods.end()
    // So does every other command on the one in view: a Secret read for a copy, the clipboard, an open.
    options.runner.stopAll()
    context = next
    views = viewsOn(context)
    stripSelected = false
    options.sources?.switchTo(next)
  }

  /** What a key does while the picker is open: true when it did something. */
  function pickerKeys(key: Key) {
    const action = keymap.handle(key, [PICKER, DIALOG])
    if (action === "choose-context") {
      if (picker.contexts?.includes(picker.highlighted)) {
        choose(picker.highlighted)
      }
      return true
    }
    // Escape is left to the dialog, which closes on it, and the arrows to the list; no other key acts behind it.
    return action === "quit" ? act(action) : false
  }

  /** Runs the action a key stands for; false when it has none here. */
  function act(action: string | null): boolean {
    if (action === "toggle") {
      return views.tree.toggle()
    }
    const fieldMove = action === null ? undefined : FIELD_MOVES.get(action)
    if (fieldMove) {
      return views.details.move(fieldMove)
    }
    const scroll = action === null ? undefined : SCROLLS.get(action)
    if (scroll) {
      return views.details.scroll(scroll)
    }
    const tab = action === null ? undefined : TAB_KEYS.get(action)
    if (tab) {
      return views.details.open(tab)
    }
    const step = action === null ? undefined : TAB_STEPS.get(action)
    if (step) {
      return views.details.cycle(step)
    }
    // `w` and the sideways scroll act on the stream while it has the focus, else on the details pane's open tab.
    const onStream = focusedScope() === STREAM
    if (action === "wrap") {
      if (onStream) {
        views.stream.toggleWrap()
        return true
      }
      return views.details.toggleWrap()
    }
    const sideways = action === null ? undefined : SIDEWAYS_STEPS.get(action)
    if (sideways) {
      if (onStream) {
        views.stream.sideways(sideways)
        return true
      }
      return views.details.sideways(sideways)
    }
    if (action === "reveal") {
      return toggleReveal()
    }
    if (action === "open") {
      open()
    } else if (action === "copy") {
      copy()
    } else if (action === "hide-stream") {
      streamMode = streamMode === "hidden" ? "shown" : "hidden"
    } else if (action === "maximize-stream") {
      streamMode = streamMode === "maximized" ? "shown" : "maximized"
    } else if (action === "filter-stream") {
      // The filter is typed in the stream pane, which a hidden stream shows again for it.
      if (streamMode === "hidden") {
        streamMode = "shown"
      }
      views.stream.openFilter()
    } else if (action === "follow") {
      views.stream.toggleFollow()
    } else if (action === "contexts") {
      openPicker()
    } else if (action === "help") {
      helpOpen = !helpOpen
    } else if (action === "quit") {
      // A watch waiting to try again would start once more after the runner stopped it.
      views.pods.end()
      clearTimeout(ageTick)
      clearMessage()
      options.sources?.stop()
      options.runner.stopAll()
      options.quit()
    } else {
      return false
    }
    return true
  }

  /**
   * The scope of the focused pane's keys, if a pane has the focus. Only a pane drawn can have it.
   * While the strip has the focus, the keys of the details pane's open tab act on the pane, which
   * shows the strip.
   */
  function focusedScope() {
    if (streamMode !== "maximized") {
      if (views.tree.focused()) {
        return TREE
      }
      if (views.details.focused() || (stripFocused && detailsDrawn)) {
        const tab = views.details.tab()
        return tab === "yaml" ? YAML : tab === "events" ? EVENTS : tab === "pods" ? PODS : DETAILS
      }
    }
    if (streamMode !== "hidden" && views.stream.typing()) {
      return FILTER
    }
    return streamMode !== "hidden" && views.stream.focused() ? STREAM : undefined
  }

  /**
   * The scopes of the keys that work now: the focused pane's, `w`'s while it wraps long lines,
   * and the tabs' while it has them, but for Left and Right while it is unwrapped, which scroll it
   * sideways.
   */
  function activeScopes() {
    const scope = focusedScope()
    if (scope === undefined) {
      return []
    }
    if (scope === FILTER) {
      return [scope]
    }
    if (scope === STREAM) {
      return views.stream.wrapped() ? [scope, WRAP] : [scope, WRAP, SIDEWAYS]
    }
    const reveal = revealTarget(scope) ? [REVEAL] : []
    if (scope === EVENTS || scope === YAML) {
      return [scope, WRAP, views.details.unwrapped() ? SIDEWAYS : TABS, ...reveal]
    }
    return [scope, TABS, ...reveal]
  }

  function drawFullHelp(frame: Frame) {
    const rows = helpRows(
      keymap.help([DIALOG, PICKER, TREE, DETAILS, EVENTS, PODS, YAML, TABS, WRAP, SIDEWAYS, REVEAL, STREAM, FILTER]),
    )
    // Around a row, the border and a column of padding on each side take four columns, the
    // scroll bar one, and three more leave a gap before it.
    const width = Math.max(...rows.map((row) => widthOf(row))) + 8
    // `center` clips the dialog to the screen: on one too short for every key, it is as tall as the screen.
    Dialog.Root(
      frame,
      {
        id: "help",
        title: "Keys",
        open: helpOpen,
        onOpenChange: (open) => (helpOpen = open),
        // Escape is left to the dialog, which closes on it.
        keys: (key: Key) => act(keymap.handle(key, DIALOG)),
      },
      (root) =>
        Dialog.Content(root, center(frame.rect, Math.min(width, frame.rect.columns - 2), rows.length + 2), (content) =>
          // Up and Down scroll the keys when the screen is too short for them, and the scroll
          // bar shows there is more; the dialog takes the focus to its viewport as it opens.
          ScrollArea.Root(frame, { id: "help-keys", label: "Keys", lines: rows }, (area) =>
            ScrollArea.Viewport(area, { ...content.rect, x: content.rect.x + 1, columns: Math.max(0, content.rect.columns - 2) }),
          ),
        ),
    )
  }

  /** Draws the context picker: the contexts, the one in view marked, or what it says while it has none. */
  function drawPicker(frame: Frame) {
    const contexts = picker.contexts ?? []
    let said = ""
    if (picker.contexts === undefined) {
      said = "Reading the kubeconfig's contexts…"
    } else if (picker.error !== "") {
      said = picker.error
    } else if (contexts.length === 0) {
      said = "The kubeconfig has no contexts."
    }
    // Around a name: the border, the dialog's padding, the list's own and the mark of the one in view.
    const wanted =
      said === "" ? Math.max(...contexts.map((name) => widthOf(name))) + 10 : Math.min(widthOf(said) + 4, 72)
    const width = Math.min(Math.max(wanted, 24), frame.rect.columns - 2)
    const lines = said === "" ? [] : wrap(said, width - 4)
    const height = Math.min((said === "" ? contexts.length : lines.length) + 2, frame.rect.rows - 2)
    Dialog.Root(
      frame,
      {
        id: "contexts",
        title: "Contexts",
        open: picker.open,
        onOpenChange: (open) => (picker.open = open),
        keys: pickerKeys,
      },
      (root) =>
        Dialog.Content(root, center(frame.rect, width, height), (content) => {
          if (said !== "") {
            const style = picker.error === "" ? frame.theme.muted : frame.theme.warning
            lines.forEach((line, row) =>
              text(frame, content.rect.x + 1, content.rect.y + row, line, style, content.rect),
            )
            return
          }
          Listbox.Root(
            frame,
            {
              id: "context-list",
              label: "Contexts",
              items: contexts.map((name) => ({ value: name, label: name })),
              // The context in view is the list's chosen item, which it marks.
              value: context,
              highlighted: picker.highlighted,
              onHighlight: (value) => (picker.highlighted = value),
              onValueChange: (value) => choose(value),
              // Letters are the app's keys, not a search of the contexts.
              typeahead: false,
              autoFocus: true,
            },
            (list) => Listbox.Content(list, content.rect),
          )
        }),
    )
  }

  /** Redraws at the next whole second, unless a redraw is already due then. */
  function redrawAtNextSecond() {
    if (ageTick === undefined) {
      ageTick = setTimeout(() => {
        ageTick = undefined
        options.redraw()
      }, 1000 - (Date.now() % 1000))
      // It keeps nothing running on its own: the app's input does that.
      ageTick.unref()
    }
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
    detailsDrawn = false
    stripFocused = drawStrip(frame, strip, context, options.store)
    if (stripFocused) {
      stripSelected = true
    }
    if (!explorer) {
      // The details pane isn't drawn, so its Pods tab has nothing to watch for.
      views.pods.stop()
    } else if (options.store.install() === "not-installed") {
      // Without an Educates 4 install there is nothing to detail: the tree's message takes the explorer.
      views.tree.draw(frame, drawBox(frame.cells, explorer, { title: "Explorer", style: muted }), true)
      views.pods.stop()
    } else {
      const [treePane, detailsPane] = split(explorer, "columns", [{ percent: 40, min: 30 }, { grow: 1 }])
      if (treePane && detailsPane) {
        // While the details pane shows the strip, no row of the tree is the one shown.
        views.tree.draw(frame, drawBox(frame.cells, treePane, { title: "Explorer", style: muted }), !stripSelected)
        if (views.tree.focused()) {
          stripSelected = false
        }
        views.details.draw(frame, detailsPane, selectedNode(), stripFocused)
        detailsDrawn = true
        if (views.details.showsAge()) {
          redrawAtNextSecond()
        }
      }
    }
    if (streamPane) {
      views.stream.draw(frame, streamPane, streamMode === "maximized", selectedNode())
    }
    const helpRect = { ...help, x: help.x + 1, columns: help.columns - 2 }
    if (message !== "") {
      text(frame, helpRect.x, helpRect.y, truncate(message, helpRect.columns), undefined, helpRect)
    } else if (picker.open) {
      // Of the keys that work everywhere, only quit works while the picker is open.
      const entries = keymap.help([PICKER, DIALOG]).filter((entry) => entry.scope !== undefined || entry.action === "quit")
      drawHelp(frame, helpRect, helpLine(entries, false))
    } else {
      const scope = focusedScope()
      const url = urlOf(selectedNode())
      /**
       * Whether the help line offers a key: not one for a tab or a URL the node lacks, nor Left
       * and Right for one tab. Home and End are named only while the strip has the focus, whose
       * Status and YAML they act on through the app; on a node's Status and YAML they work as
       * well, as the page keys do in the YAML's own viewport, and their lines leave them to the
       * full help.
       */
      const offered = (entry: KeyHelpEntry) => {
        const tab = TAB_KEYS.get(entry.action)
        if (tab) {
          return detailsDrawn && views.details.tabs().includes(tab)
        }
        if (TAB_STEPS.has(entry.action)) {
          return detailsDrawn && views.details.tabs().length > 1
        }
        if (HOME_AND_END.has(entry.action)) {
          return stripFocused
        }
        return entry.action !== "open" || (url !== undefined && url !== "")
      }
      // While the filter is typed in, the keys that work everywhere are its text.
      const entries = keymap
        .help(activeScopes())
        .filter((entry) => (scope === FILTER ? entry.scope === FILTER : offered(entry)))
      drawHelp(frame, helpRect, helpLine(entries, scope === STREAM))
    }
    drawFullHelp(frame)
    drawPicker(frame)
  }

  return {
    view,
    keys: (key) => {
      clearMessage()
      return act(keymap.handle(key, activeScopes()))
    },
    // The terminal's own palette, through the default theme.
    theme: defaultTheme,
    // Clicks and the wheel, without a redraw for every move of the pointer.
    mouse: { motion: false },
  }
}
