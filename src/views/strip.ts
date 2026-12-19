import { definePrimitive, type Frame, type Rect, type StyleInput, type Theme, text, truncate, widthOf } from "tui"
import { HEALTH, type Health, type Store } from "../store/store.ts"
import { phaseStyle } from "./phase-style.ts"

/** The strip's node id, which the stream's installer entries relate to. */
export const STRIP = HEALTH

/**
 * A part that takes the focus, from `Tab` or a click, and draws what its body draws. It has no
 * keys of its own, so every key reaches the app's.
 */
const Strip = definePrimitive({
  name: "strip",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => ({ Root, Content: slot("content", { focusable: true }) }),
})

/** What a missing value shows. */
const NONE = "–"

/** The strip's short names of EducatesClusterConfig's service conditions and of the platform's components. */
const NAMES = new Map<string, string>([
  ["CertificatesReady", "certs"],
  ["IngressReady", "ingress"],
  ["DNSReady", "dns"],
  ["PolicyEnforcementReady", "policy"],
  ["SecretsManager", "secrets"],
  ["SessionManager", "sessions"],
  ["LookupService", "lookup"],
])

/** A run of the strip's text, in its style. */
interface Run {
  text: string
  style?: StyleInput
}

/** The mark the strip ends with while any watch is retrying, or "" while none is. */
function retryMark(store: Store) {
  const retrying = store.watches().filter((watch) => watch.state.state === "retrying").length
  return retrying === 0 ? "" : `! ${retrying} ${retrying === 1 ? "watch" : "watches"} retrying`
}

/**
 * What the strip says of the installer resources: EducatesClusterConfig's phase, its mode and its
 * service conditions, then SecretsManager, SessionManager and LookupService, each in the colour
 * of its condition, and "–" for a resource the cluster doesn't hold.
 */
function healthRuns(theme: Theme, health: Health): Run[] {
  const separator = { text: " · ", style: theme.muted }
  const space = { text: " " }
  const [config, ...components] = health.resources
  const runs: Run[] = [separator, { text: "cluster ", style: theme.muted }]
  if (config?.object) {
    runs.push({ text: config.phase ?? NONE, style: phaseStyle(theme, config.phase ? config.group : "unknown") })
    if (health.mode !== undefined) {
      runs.push(space, { text: health.mode })
    }
  } else {
    runs.push({ text: NONE, style: theme.muted })
  }
  runs.push(separator)
  health.services.forEach((service, at) => {
    if (at > 0) {
      runs.push(space)
    }
    runs.push({ text: NAMES.get(service.type) ?? service.type, style: phaseStyle(theme, service.group) })
  })
  runs.push(separator)
  components.forEach((component, at) => {
    if (at > 0) {
      runs.push(space)
    }
    runs.push({ text: NAMES.get(component.kind) ?? component.kind, style: phaseStyle(theme, component.group) })
    if (!component.object) {
      runs.push(space, { text: NONE, style: theme.muted })
    }
  })
  return runs
}

/** Draws `runs` from `x` along the row of `clip`, cutting the last that doesn't fit with an ellipsis. */
function drawRuns(frame: Frame, x: number, clip: Rect, runs: readonly Run[]) {
  let at = x
  for (const run of runs) {
    const room = clip.x + clip.columns - at
    if (widthOf(run.text) > room) {
      text(frame, at, clip.y, truncate(run.text, Math.max(0, room)), run.style, clip)
      return
    }
    at = text(frame, at, clip.y, run.text, run.style, clip)
  }
}

/**
 * Draws the strip: the context in view, then the installer resources' health or that the context
 * has no Educates 4 install, and at its right end the mark of any watch retrying. Drawn before
 * the tree, it comes before it in the `Tab` cycle. It takes the focus while there is an install
 * whose details to show, and says whether it has it.
 */
export function drawStrip(frame: Frame, rect: Rect, context: string, store: Store): boolean {
  const install = store.install()
  let focused = false
  Strip.Root(frame, { id: "strip", label: STRIP, focusable: install !== "not-installed" }, (root) =>
    Strip.Content(root, rect, (part) => {
      // Read while drawing, so what's drawn after the strip shows this frame's focus.
      focused = part.focused
      const mark = retryMark(store)
      const markAt = rect.x + rect.columns - 1 - widthOf(mark)
      // The line's own text stops a column short of the mark.
      const line = { ...rect, x: rect.x + 1, columns: Math.max(0, markAt - rect.x - 2) }
      const runs: Run[] = [{ text: `context ${context}`, style: focused ? frame.theme.highlight : undefined }]
      if (install === "not-installed") {
        runs.push({ text: " · no Educates 4 install", style: frame.theme.warning })
      } else if (install === "installed") {
        runs.push(...healthRuns(frame.theme, store.health()))
      }
      drawRuns(frame, line.x, line, runs)
      if (mark !== "") {
        text(frame, markAt, rect.y, mark, phaseStyle(frame.theme, "failed"), rect)
      }
    }),
  )
  return focused
}
