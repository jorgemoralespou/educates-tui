import { NONE } from "../words.ts"

/** How long ago `created` was, in its largest whole unit, as kubectl's age column gives it, or "–". */
export function age(created: string | undefined) {
  const elapsed = created === undefined ? Number.NaN : Date.now() - Date.parse(created)
  if (Number.isNaN(elapsed)) {
    return NONE
  }
  const seconds = Math.max(0, Math.floor(elapsed / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m`
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h`
  }
  return `${Math.floor(seconds / 86400)}d`
}
