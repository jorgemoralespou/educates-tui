/** The groups a phase falls in, which decide the colour it's drawn in. */
export type PhaseGroup = "ready" | "progressing" | "idle" | "stopping" | "failed" | "unknown"

/** The group of an Educates resource's phase; a resource with no phase yet is unknown. */
export function phaseGroup(phase: string | undefined): PhaseGroup {
  switch (phase) {
    case "Running":
    case "Allocated":
      return "ready"
    case "Pending":
    case "Allocating":
    case "Retrying":
      return "progressing"
    case "Available":
      return "idle"
    case "Stopping":
      return "stopping"
    case "Failed":
      return "failed"
    default:
      return "unknown"
  }
}

/** The group of a condition's status: ready when `True`, failed when `False`, otherwise unknown. */
export function conditionGroup(status: string | undefined): PhaseGroup {
  switch (status) {
    case "True":
      return "ready"
    case "False":
      return "failed"
    default:
      return "unknown"
  }
}
