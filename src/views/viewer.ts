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
  widthOf,
} from "tui"
import type { ProcessRunner } from "../runner/process-runner.ts"

export interface ViewerOptions {
  runner: ProcessRunner
  /** The kube context in view. */
  context: string
  /** Ends the app, once every subprocess is stopped. */
  quit: () => void
}

/** The scope of the keys that work only while a dialog is open. */
const DIALOG = "dialog"

const keymap = createKeymap([
  { keys: "?", action: "help", description: "help" },
  { keys: ["q", "ctrl+c"], action: "quit", description: "quit" },
  { keys: "escape", action: "close", description: "close", scope: DIALOG },
])

/** The help line names each action by its first key; the full help lists them all. */
function helpLine(entries: readonly KeyHelpEntry[]): KeyHelpEntry[] {
  return entries.map((entry) => ({ ...entry, keys: entry.keys.slice(0, 1) }))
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

  /** Runs an action; false when the key has none here. */
  function act(action: string | null): boolean {
    if (action === "help") {
      helpOpen = !helpOpen
    } else if (action === "quit") {
      options.runner.stopAll()
      options.quit()
    } else {
      return false
    }
    return true
  }

  function drawFullHelp(frame: Frame) {
    const rows = helpRows(keymap.help(DIALOG))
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
        keys: (key: Key) => act(keymap.handle(key, DIALOG)),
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
    const [strip, explorer, stream, help] = split(frame.rect, "rows", [
      1,
      { grow: 1 },
      { percent: 30, min: 6 },
      1,
    ])
    if (!strip || !explorer || !stream || !help) {
      return
    }
    const muted = frame.styles.style(frame.theme.muted)
    text(frame, strip.x + 1, strip.y, `context ${options.context}`)
    drawBox(frame.cells, explorer, { title: "Explorer", style: muted })
    drawBox(frame.cells, stream, { title: "Activity", style: muted })
    drawHelp(frame, { ...help, x: help.x + 1, columns: help.columns - 2 }, helpLine(keymap.help()))
    drawFullHelp(frame)
  }

  return {
    view,
    keys: (key) => act(keymap.handle(key)),
    // The terminal's own palette, through the default theme.
    theme: defaultTheme,
    // Clicks and the wheel, without a redraw for every move of the pointer.
    mouse: { motion: false },
  }
}
