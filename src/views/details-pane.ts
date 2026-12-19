import { drawBox, type Frame, type Rect, Tabs } from "tui"
import type { Store } from "../store/store.ts"

/** The details pane's tabs. Events, Pods and YAML come later. */
const TABS = [{ value: "status", label: "Status" }]

/** The details of the node selected in the tree, in tabs, with the view state they keep. */
export interface DetailsPane {
  /** Draws the pane in `rect`, its border included, for the node `selected` names. */
  draw(frame: Frame, rect: Rect, selected: string): void
  /** Opens the tab `tab` names; false when the pane has no such tab. */
  open(tab: string): boolean
}

export function createDetailsPane(_store: Store): DetailsPane {
  let tab = "status"

  function draw(frame: Frame, rect: Rect, _selected: string) {
    const inside = drawBox(frame.cells, rect, { title: "Details", style: frame.styles.style(frame.theme.muted) })
    const area = { ...inside, x: inside.x + 1, columns: Math.max(0, inside.columns - 2) }
    Tabs.Root(
      frame,
      {
        id: "details-tabs",
        label: "Details",
        items: TABS,
        value: tab,
        onValueChange: (value) => {
          tab = value
        },
        // `1` to `4` and a click open a tab: Tab moves between the panes, not the tabs.
        focusable: false,
      },
      (root) => Tabs.List(root, { ...area, rows: 1 }),
    )
  }

  return {
    draw,
    open: (next) => {
      if (!TABS.some((candidate) => candidate.value === next)) {
        return false
      }
      tab = next
      return true
    },
  }
}
