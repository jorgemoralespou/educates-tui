import type { EducatesKind, KubeObject } from "../sources/kube.ts"

/** What a portal's inline password or client secret shows in place of its value: the Status's mask. */
export const SECRET_MASK = "••••••••"

/** Where a TrainingPortal's spec sets its event access code, which attendees type to reach it. */
export const ACCESS_CODE: readonly string[] = ["spec", "portal", "password"]

/**
 * Where a TrainingPortal can hold its credentials inline: its event access code, and the admin
 * and robot passwords and the robot client's secret, in its spec, as the deprecated `credentials`
 * and `clients` fields set them, and in its status, where older releases reported them.
 */
const INLINE_SECRETS: readonly (readonly string[])[] = [
  ACCESS_CODE,
  ["spec", "portal", "credentials", "admin", "password"],
  ["spec", "portal", "credentials", "robot", "password"],
  ["spec", "portal", "clients", "robot", "secret"],
  ["status", "educates", "credentials", "admin", "password"],
  ["status", "educates", "credentials", "robot", "password"],
  ["status", "educates", "clients", "robot", "secret"],
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/**
 * `value` with `change` made to what it holds at `path`, the records on the way copied, or
 * `value` itself when it holds nothing there or the change leaves it as it was.
 */
function updated(value: unknown, path: readonly string[], change: (held: unknown) => unknown): unknown {
  const [key, ...rest] = path
  if (key === undefined) {
    return change(value)
  }
  if (!isRecord(value) || !(key in value)) {
    return value
  }
  const held = value[key]
  const next = updated(held, rest, change)
  if (next === held) {
    return value
  }
  // Copied field by field: natively, a spread can order the fields otherwise (scriptc's SC6014).
  const copy: Record<string, unknown> = {}
  for (const [field, kept] of Object.entries(value)) {
    copy[field] = field === key ? next : kept
  }
  return copy
}

/** What `value` holds at `path`, or undefined when it holds nothing there. */
function heldAt(value: unknown, path: readonly string[]): unknown {
  let held = value
  for (const key of path) {
    if (!isRecord(held)) {
      return undefined
    }
    held = held[key]
  }
  return held
}

/** Whether `value` is a secret to mask: a string that isn't empty, since an empty one sets none. */
function isSecret(value: unknown): value is string {
  return typeof value === "string" && value !== ""
}

/** `value` with every inline secret it holds masked. */
function masked(value: unknown): unknown {
  return INLINE_SECRETS.reduce(
    (object, path) => updated(object, path, (held) => (isSecret(held) ? SECRET_MASK : held)),
    value,
  )
}

/**
 * The masked secrets `x` reveals, by kind, each read from the cluster only when it is revealed:
 * a portal's event access code. The inline admin and robot credentials are never revealed.
 */
export const REVEALED_SECRETS: ReadonlyMap<EducatesKind, readonly (readonly string[])[]> = new Map([
  ["TrainingPortal", [ACCESS_CODE]],
])

/** Whether two paths name the same field. */
export function samePath(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((key, at) => key === other[at])
}

/** A secret `x` shows in place of its mask: where the object holds it, and its value as read. */
export interface Revealed {
  path: readonly string[]
  value: string
}

/** The secrets `object`, as kubectl printed it, holds at `paths`, for `x` to show. */
export function secretsAt(object: unknown, paths: readonly (readonly string[])[]): Revealed[] {
  return paths.flatMap((path) => {
    const value = heldAt(object, path)
    return isSecret(value) ? [{ path, value }] : []
  })
}

/** `object` with each revealed secret in place of the mask the store holds at its path. */
export function withRevealed(object: KubeObject, revealed: readonly Revealed[]): KubeObject {
  const shown = revealed.reduce<unknown>(
    (value, secret) => updated(value, secret.path, (held) => (held === SECRET_MASK ? secret.value : held)),
    object,
  )
  return shown === object ? object : (shown as KubeObject)
}

/** Whether `object` sets a secret at `path`, which the store holds masked. */
export function setsSecret(object: KubeObject, path: readonly string[]): boolean {
  return isSecret(heldAt(object, path))
}

/**
 * An annotation's text with the inline secrets of the object it holds as JSON masked, as
 * `kubectl.kubernetes.io/last-applied-configuration` and `kopf.zalando.org/last-handled-configuration`
 * hold the portal's spec, or the text itself when it holds none.
 */
function maskedAnnotation(text: unknown): unknown {
  if (typeof text !== "string") {
    return text
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return text
  }
  const next = masked(parsed)
  return next === parsed ? text : `${JSON.stringify(next)}${text.endsWith("\n") ? "\n" : ""}`
}

/**
 * A TrainingPortal with the credentials it holds inline masked, in the object and in the
 * annotations that repeat its spec: what the store keeps of it, so no view can show them.
 */
export function withoutInlineSecrets(portal: KubeObject): KubeObject {
  let object = masked(portal)
  const metadata = isRecord(object) ? object.metadata : undefined
  const annotations = isRecord(metadata) && isRecord(metadata.annotations) ? metadata.annotations : {}
  for (const key of Object.keys(annotations)) {
    object = updated(object, ["metadata", "annotations", key], maskedAnnotation)
  }
  return object === portal ? portal : (object as KubeObject)
}
