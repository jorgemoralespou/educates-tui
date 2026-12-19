import type { Key } from "tui"

/** The arrow keys a list, a table or the context picker moves its highlight by. */
export type VerticalArrow = "up" | "down"

/** The arrow keys the tree moves by: right expands a branch and left collapses it. */
export type ArrowDirection = VerticalArrow | "left" | "right"

/**
 * The arrow key `direction` names, as a part takes it, made from a key that stands for it, such
 * as `j` for down: what the app passes to a part's `navigate`.
 */
export function asArrow(key: Key, direction: ArrowDirection): Key {
  return { ...key, name: direction, base: direction, text: "" }
}
