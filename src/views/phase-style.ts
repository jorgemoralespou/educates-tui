import type { StyleInput, Theme } from "tui"
import type { PhaseGroup } from "../store/phase.ts"

/** The style a phase group is drawn in: one role of the theme each, so the terminal's palette. */
export function phaseStyle(theme: Theme, group: PhaseGroup): StyleInput {
  switch (group) {
    case "ready":
      return theme.success
    case "progressing":
      return theme.warning
    case "idle":
      return theme.info
    case "stopping":
      return theme.primary
    case "failed":
      return theme.destructive
    case "unknown":
      return theme.muted
  }
}
