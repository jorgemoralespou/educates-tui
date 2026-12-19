/**
 * The Kubernetes objects the app reads, typed by the fields it uses. Every field kubectl may leave
 * out is optional: a native build checks a parsed document against its type, and the fields the
 * types don't declare stay on the object for the views that show it whole.
 */

/** The Educates kinds the store holds. */
export type EducatesKind =
  | "TrainingPortal"
  | "WorkshopEnvironment"
  | "WorkshopSession"
  | "WorkshopAllocation"
  | "Workshop"
  | "EducatesClusterConfig"
  | "SecretsManager"
  | "SessionManager"
  | "LookupService"

export interface OwnerReference {
  kind?: string
  name?: string
}

/** A condition of an installer resource's status. */
export interface Condition {
  type?: string
  status?: string
  reason?: string
  message?: string
  lastTransitionTime?: string
}

export interface KubeObject {
  apiVersion?: string
  kind?: string
  metadata?: {
    name?: string
    resourceVersion?: string
    creationTimestamp?: string
    labels?: Record<string, string>
    ownerReferences?: OwnerReference[]
  }
  spec?: {
    /** The workshop an environment or a session runs. */
    workshop?: { name?: string }
    /** The workshops a portal lists. */
    workshops?: { name?: string }[]
    /** A session's id, which names its namespace, or the user an allocation gives a session to. */
    session?: { id?: string; user?: string }
    /** EducatesClusterConfig's mode: `Managed` or `Inline`. */
    mode?: string
    /** A workshop's title, difficulty, duration and URL. */
    title?: string
    difficulty?: string
    duration?: string
    url?: string
  }
  status?: {
    educates?: {
      phase?: string
      message?: string
      url?: string
      namespace?: string
      capacity?: number
      reserved?: number
      /** The Secret that holds a portal's admin credentials; its robot credentials are never read. */
      credentialSecrets?: { admin?: string }
    }
    /** The phase of an installer resource, which keeps it outside `educates`. */
    phase?: string
    conditions?: Condition[]
    /** The version a SecretsManager, SessionManager or LookupService installed. */
    installedVersion?: string
    /** EducatesClusterConfig's bundled charts' versions, by chart name. */
    bundledChartVersions?: Record<string, string>
  }
}

/** One event of `kubectl get --watch --output-watch-events -o json`. */
export interface WatchEvent {
  type: "ADDED" | "MODIFIED" | "DELETED"
  object: KubeObject
}

/** A watch event's type and object, before the object is checked. */
interface RawWatchEvent {
  type?: string
  object?: unknown
}

/** The objects of a `kubectl get -o json` list, or null when the document isn't one. */
export function parseList(document: string): KubeObject[] | null {
  try {
    const list = JSON.parse(document) as { items?: KubeObject[] }
    return list.items ?? null
  } catch {
    return null
  }
}

/**
 * A watch event that adds, changes or deletes an object, or null for any other document: a
 * bookmark, an error, or text that isn't an event.
 */
export function parseWatchEvent(document: string): WatchEvent | null {
  try {
    const raw = JSON.parse(document) as RawWatchEvent
    const type = raw.type
    if (type !== "ADDED" && type !== "MODIFIED" && type !== "DELETED") {
      return null
    }
    // An error event's object is a Status, whose `status` is a string: check the object only now.
    const object = raw.object as KubeObject
    return { type, object }
  } catch {
    return null
  }
}

/** An object's name, or "" when it has none. */
export function nameOf(object: KubeObject) {
  return object.metadata?.name ?? ""
}

/** A container's status, typed by the fields the Pods tab reads. */
export interface ContainerStatus {
  name?: string
  ready?: boolean
  restartCount?: number
  state?: { waiting?: { reason?: string } }
}

/** A pod, typed by the fields the Pods tab reads. */
export interface Pod {
  metadata?: {
    name?: string
    namespace?: string
    resourceVersion?: string
    creationTimestamp?: string
  }
  spec?: { containers?: { name?: string }[] }
  status?: {
    phase?: string
    initContainerStatuses?: ContainerStatus[]
    containerStatuses?: ContainerStatus[]
  }
}

/** One event of a pod watch. */
export interface PodEvent {
  type: "ADDED" | "MODIFIED" | "DELETED"
  object: Pod
}

/** The pods of a `kubectl get pods -o json` list, or null when the document isn't one. */
export function parsePodList(document: string): Pod[] | null {
  try {
    const list = JSON.parse(document) as { items?: Pod[] }
    return list.items ?? null
  } catch {
    return null
  }
}

/** A pod watch event that adds, changes or deletes a pod, or null for any other document. */
export function parsePodEvent(document: string): PodEvent | null {
  try {
    const raw = JSON.parse(document) as RawWatchEvent
    const type = raw.type
    if (type !== "ADDED" && type !== "MODIFIED" && type !== "DELETED") {
      return null
    }
    // An error event's object is a Status, whose `status` is a string: check the object only now.
    const object = raw.object as Pod
    return { type, object }
  } catch {
    return null
  }
}

/**
 * A Kubernetes Event, typed by the fields the stream and the Events tab read. kubectl prints the
 * timestamps an Event doesn't use, and an Event's own series, as `null`, which a native build
 * checks against the type: those fields allow it.
 */
export interface KubeEvent {
  metadata?: {
    name?: string
    namespace?: string
    resourceVersion?: string
    creationTimestamp?: string
  }
  /** What the Event is about. */
  involvedObject?: {
    apiVersion?: string
    kind?: string
    name?: string
    namespace?: string
  }
  type?: string
  reason?: string
  message?: string
  /** How many times it happened, for an Event that doesn't count in a series. */
  count?: number | null
  firstTimestamp?: string | null
  lastTimestamp?: string | null
  /** When it happened, for an Event made through `events.k8s.io`, which leaves the timestamps out. */
  eventTime?: string | null
  /** How many times, and when last, an `events.k8s.io` Event happened again. */
  series?: { count?: number | null; lastObservedTime?: string | null } | null
}

/** One event of the Event watch. */
export interface KubeEventChange {
  type: "ADDED" | "MODIFIED" | "DELETED"
  object: KubeEvent
}

/** The Events of a `kubectl get events -o json` list, or null when the document isn't one. */
export function parseEventList(document: string): KubeEvent[] | null {
  try {
    const list = JSON.parse(document) as { items?: KubeEvent[] }
    return list.items ?? null
  } catch {
    return null
  }
}

/** An Event watch event that adds, changes or deletes an Event, or null for any other document. */
export function parseEventChange(document: string): KubeEventChange | null {
  try {
    const raw = JSON.parse(document) as RawWatchEvent
    const type = raw.type
    if (type !== "ADDED" && type !== "MODIFIED" && type !== "DELETED") {
      return null
    }
    // An error event's object is a Status, whose `status` is a string: check the object only now.
    const object = raw.object as KubeEvent
    return { type, object }
  } catch {
    return null
  }
}
