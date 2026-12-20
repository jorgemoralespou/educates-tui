import type { KubeObject } from "../sources/kube.ts"

/** What a secret an object holds inline shows in place of its value: the Status's mask. */
export const SECRET_MASK = "••••••••"

/** A field of an object, by the keys from its root. */
type FieldPath = readonly string[]

/** Where a TrainingPortal's spec sets its event access code, which attendees type to reach it. */
export const ACCESS_CODE: FieldPath = ["spec", "portal", "password"]

/**
 * Where a WorkshopSession's spec sets the password of its workshop dashboard, and a
 * WorkshopEnvironment's the password its requested sessions get.
 */
const SESSION_PASSWORD: FieldPath = ["spec", "session", "password"]

/** Where a WorkshopEnvironment's spec sets the token a workshop request must give. */
const REQUEST_TOKEN: FieldPath = ["spec", "request", "token"]

/**
 * Where a WorkshopSession's spec sets the password that unlocks its configuration, its
 * kubeconfig among it, from the workshop gateway.
 */
const CONFIG_PASSWORD: FieldPath = ["spec", "session", "config", "password"]

/**
 * The secrets each kind can hold inline, which the store masks. A TrainingPortal's are its event
 * access code, and the admin and robot passwords and the robot client's secret, in its spec, as
 * the deprecated `credentials` and `clients` fields set them, and in its status, where older
 * releases reported them. A WorkshopEnvironment's are its sessions' password and its request
 * token, and a WorkshopSession's its dashboard's password and its config password.
 */
const INLINE_SECRETS: ReadonlyMap<string, readonly FieldPath[]> = new Map([
  [
    "TrainingPortal",
    [
      ACCESS_CODE,
      ["spec", "portal", "credentials", "admin", "password"],
      ["spec", "portal", "credentials", "robot", "password"],
      ["spec", "portal", "clients", "robot", "secret"],
      ["status", "educates", "credentials", "admin", "password"],
      ["status", "educates", "credentials", "robot", "password"],
      ["status", "educates", "clients", "robot", "secret"],
    ],
  ],
  ["WorkshopEnvironment", [SESSION_PASSWORD, REQUEST_TOKEN]],
  ["WorkshopSession", [SESSION_PASSWORD, CONFIG_PASSWORD]],
])

/**
 * The masked secrets `x` reveals, by kind, each read from the cluster only when it is revealed:
 * a portal's event access code, an environment's sessions' password and request token, and a
 * session's dashboard's password. A portal's inline admin and robot credentials and a session's
 * config password are never revealed.
 */
export const REVEALED_SECRETS: ReadonlyMap<string, readonly FieldPath[]> = new Map([
  ["TrainingPortal", [ACCESS_CODE]],
  ["WorkshopEnvironment", [SESSION_PASSWORD, REQUEST_TOKEN]],
  ["WorkshopSession", [SESSION_PASSWORD]],
])

/** What a message calls each secret `x` reveals. */
const SECRET_NAMES: readonly { path: FieldPath; name: string }[] = [
  { path: ACCESS_CODE, name: "access code" },
  { path: SESSION_PASSWORD, name: "password" },
  { path: REQUEST_TOKEN, name: "request token" },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/**
 * `value` with `change` made to what it holds at `path`, the records on the way copied, or
 * `value` itself when it holds nothing there or the change leaves it as it was.
 */
function updated(value: unknown, path: FieldPath, change: (held: unknown) => unknown): unknown {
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
function heldAt(value: unknown, path: FieldPath): unknown {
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

/** `value` with every secret it holds at `paths` masked. */
function masked(value: unknown, paths: readonly FieldPath[]): unknown {
  return paths.reduce(
    (object, path) => updated(object, path, (held) => (isSecret(held) ? SECRET_MASK : held)),
    value,
  )
}

/** Whether two paths name the same field. */
export function samePath(one: FieldPath, other: FieldPath): boolean {
  return one.length === other.length && one.every((key, at) => key === other[at])
}

/** A secret `x` shows in place of its mask: where the object holds it, and its value as read. */
export interface Revealed {
  path: FieldPath
  value: string
}

/** The secrets `object`, as kubectl printed it, holds at `paths`, for `x` to show. */
export function secretsAt(object: unknown, paths: readonly FieldPath[]): Revealed[] {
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
export function setsSecret(object: KubeObject, path: FieldPath): boolean {
  return isSecret(heldAt(object, path))
}

/** What a message calls the secrets at `paths`, as "the password and request token". */
export function secretNames(paths: readonly FieldPath[]): string {
  const named = SECRET_NAMES.filter((secret) => paths.some((path) => samePath(path, secret.path)))
  return `the ${named.map((secret) => secret.name).join(" and ")}`
}

/**
 * An annotation's text with the secrets at `paths` of the object it holds as JSON masked, as
 * `kubectl.kubernetes.io/last-applied-configuration` and `kopf.zalando.org/last-handled-configuration`
 * hold the object's spec, or the text itself when it holds none.
 */
function maskedAnnotation(text: unknown, paths: readonly FieldPath[]): unknown {
  if (typeof text !== "string") {
    return text
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return text
  }
  const next = masked(parsed, paths)
  return next === parsed ? text : `${JSON.stringify(next)}${text.endsWith("\n") ? "\n" : ""}`
}

/**
 * An object of `kind` with the secrets it holds inline masked, in the object and in the
 * annotations that repeat its spec: what the store keeps of it, so no view can show them.
 */
export function withoutInlineSecrets(kind: string, given: KubeObject): KubeObject {
  const paths = INLINE_SECRETS.get(kind)
  if (paths === undefined) {
    return given
  }
  let object = masked(given, paths)
  const metadata = isRecord(object) ? object.metadata : undefined
  const annotations = isRecord(metadata) && isRecord(metadata.annotations) ? metadata.annotations : {}
  for (const key of Object.keys(annotations)) {
    object = updated(object, ["metadata", "annotations", key], (text) => maskedAnnotation(text, paths))
  }
  return object === given ? given : (object as KubeObject)
}
