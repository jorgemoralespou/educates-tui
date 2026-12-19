/** Words the store and the views both show. */

/** What a missing value shows: a phase, a field, a count or a resource the cluster doesn't hold. */
export const NONE = "–"

/** A count and its noun, the noun with an "s" unless the count is 1: "1 portal", "11 environments". */
export function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}
