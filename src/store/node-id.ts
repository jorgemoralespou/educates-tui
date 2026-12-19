/**
 * A tree node's id. A resource's is its kind and name, as `TrainingPortal/solo-io`, so selection
 * and expansion survive any change in the store; the roots, the group and the health strip have
 * ids of their own, with no slash.
 */
export function nodeIdOf(kind: string, name: string) {
  return `${kind}/${name}`
}

/** The kind and name a resource's node id holds, or null for the id of a root, the group or the strip. */
export function splitNodeId(id: string): { kind: string; name: string } | null {
  const slash = id.indexOf("/")
  return slash < 0 ? null : { kind: id.slice(0, slash), name: id.slice(slash + 1) }
}
