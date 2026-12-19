import {
  type Condition,
  type EducatesKind,
  type KubeEvent,
  type KubeEventChange,
  type KubeObject,
  nameOf,
  type WatchEvent,
} from "../sources/kube.ts"
import type { PodScope } from "../sources/pods.ts"
import { NONE, plural } from "../words.ts"
import { withoutInlineSecrets } from "./inline-secrets.ts"
import { nodeIdOf, splitNodeId } from "./node-id.ts"
import { conditionGroup, type PhaseGroup, phaseGroup } from "./phase.ts"

/** A session in the tree. */
export interface SessionNode {
  /** Its kind and name: what keeps it selected and expanded through every change. */
  id: string
  name: string
  phase?: string
  group: PhaseGroup
}

/** An environment in the tree, with its sessions. */
export interface EnvironmentNode {
  id: string
  name: string
  phase?: string
  group: PhaseGroup
  /** The workshop its spec runs. */
  workshop: string
  /** How many sessions it can hold, from its `status.educates`. */
  capacity?: number
  /** Its sessions given to a user: `Allocated`. */
  allocated: number
  /** Its sessions waiting for a user: `Available`. */
  available: number
  /** Its sessions on their way: `Pending`, `Allocating`, or no phase yet. */
  starting: number
  sessions: SessionNode[]
}

/** A training portal in the tree, with its environments. */
export interface PortalNode {
  id: string
  name: string
  phase?: string
  group: PhaseGroup
  environments: EnvironmentNode[]
}

/** A workshop in the tree. */
export interface WorkshopNode {
  id: string
  name: string
  /** Its `spec.title`. */
  title?: string
}

/**
 * The explorer's tree: the Portals root's portals, the environments without a portal and the
 * Workshops root's workshops, sorted by name at every level.
 */
export interface ResourceTree {
  portals: PortalNode[]
  /**
   * The environments that name no portal the store holds, with their sessions. Until the portals
   * are listed, an environment that names a portal is taken to belong to it.
   */
  environmentsWithoutPortal: EnvironmentNode[]
  workshops: WorkshopNode[]
}

/** How many of a node's sessions are in one phase: none for a session with no phase yet. */
export interface SessionCount {
  phase: string | undefined
  count: number
}

/** What a portal's Status shows. */
export interface PortalDetails {
  kind: "TrainingPortal"
  name: string
  phase: string | undefined
  group: PhaseGroup
  message: string | undefined
  url: string | undefined
  /** Its `status.educates.namespace`. */
  namespace: string | undefined
  /** The name of the Secret in its namespace that holds its admin credentials. */
  adminSecret: string | undefined
  /** The workshops its spec lists, in its order. */
  workshops: string[]
  /** How many environments belong to it. */
  environments: number
  /** Its environments' sessions by phase. */
  sessions: SessionCount[]
}

/** What an environment's Status shows. */
export interface EnvironmentDetails {
  kind: "WorkshopEnvironment"
  name: string
  phase: string | undefined
  group: PhaseGroup
  message: string | undefined
  /** The workshop its spec runs. */
  workshop: string | undefined
  /** The portal it belongs to, if any. */
  portal: string | undefined
  /** Its namespace, which is its name. */
  namespace: string
  /** How many sessions it can hold and keeps ready, from its `status.educates`. */
  capacity: number | undefined
  reserved: number | undefined
  sessions: SessionCount[]
}

/** What a session's Status shows of its WorkshopAllocation. */
export interface AllocationDetails {
  phase: string | undefined
  group: PhaseGroup
  message: string | undefined
  /** The user it gives the session to. */
  user: string | undefined
}

/** What a session's Status shows. */
export interface SessionDetails {
  kind: "WorkshopSession"
  name: string
  phase: string | undefined
  group: PhaseGroup
  message: string | undefined
  url: string | undefined
  environment: string | undefined
  portal: string | undefined
  workshop: string | undefined
  /** `<environment>-<spec.session.id>`, when it has both. */
  namespace: string | undefined
  /** When it was created: its `metadata.creationTimestamp`. */
  created: string | undefined
  /** Its WorkshopAllocation, once it has one. */
  allocation: AllocationDetails | undefined
}

/** What a workshop's Status shows. */
export interface WorkshopDetails {
  kind: "Workshop"
  name: string
  title: string | undefined
  difficulty: string | undefined
  duration: string | undefined
  /** Its `spec.url`. */
  url: string | undefined
  /** The portals whose spec lists it, by name. */
  portals: string[]
  /** The environments whose spec runs it, by name. */
  environments: string[]
}

/** The details a node of each kind has, told apart by its kind. */
export type NodeDetails = PortalDetails | EnvironmentDetails | SessionDetails | WorkshopDetails

/** The kinds of the installer resources, which the health strip shows. */
export type InstallerKind = "EducatesClusterConfig" | "SecretsManager" | "SessionManager" | "LookupService"

/** A condition of an installer resource, as its status reports it. */
export interface InstallerCondition {
  type: string
  /** `True`, `False` or `Unknown`, or none for a condition the resource doesn't report. */
  status: string | undefined
  group: PhaseGroup
  reason: string | undefined
  message: string | undefined
  lastTransitionTime: string | undefined
}

/** One of the installer resources, of which a cluster holds at most one of each kind. */
export interface InstallerStatus {
  kind: InstallerKind
  /** The resource, whole, or none when the cluster doesn't hold one. */
  object: KubeObject | undefined
  phase: string | undefined
  /** The group of its `Ready` condition, which it is drawn in. */
  group: PhaseGroup
  /** Its conditions, in its status's order. */
  conditions: InstallerCondition[]
  installedVersion: string | undefined
}

/** A chart that EducatesClusterConfig bundles, and its version. */
export interface ChartVersion {
  chart: string
  version: string
}

/** What the health strip and its details show. */
export interface Health {
  /** EducatesClusterConfig, SecretsManager, SessionManager and LookupService, in that order. */
  resources: InstallerStatus[]
  /** EducatesClusterConfig's `spec.mode`. */
  mode: string | undefined
  /**
   * EducatesClusterConfig's CertificatesReady, IngressReady, DNSReady and PolicyEnforcementReady
   * conditions, in that order, each with no status when it doesn't report it.
   */
  services: InstallerCondition[]
  /** EducatesClusterConfig's `status.bundledChartVersions`, in its order. */
  charts: ChartVersion[]
}

/** One object the store took in, changed or let go of. */
export interface ResourceChange {
  change: "created" | "changed" | "deleted"
  kind: EducatesKind
  name: string
}

/**
 * Where a kind's watch stands: starting until its first list is in, live while it runs, retrying
 * after a failure, or not installed when the server doesn't have the resource type.
 */
export type WatchState =
  | { state: "starting" }
  | { state: "live" }
  | {
      state: "retrying"
      /** kubectl's error, on one line. */
      error: string
      /** When the next attempt starts, in milliseconds since the epoch. */
      nextAttempt: number
    }
  | { state: "not-installed" }

/** What a watch is of: an Educates kind, or `Event` for the Warning Events. */
export type WatchKind = EducatesKind | "Event"

/** A watch and its state. */
export interface WatchStatus {
  kind: WatchKind
  state: WatchState
}

/**
 * One entry of the activity stream: a change to a watched resource, a Warning Event, a change in
 * a watch's state, or the app's own summary line.
 */
export interface StreamEntry {
  /** Its place in the stream, one more than the entry before it: it names the entry while older ones are dropped. */
  seq: number
  /**
   * When the store took it in, in milliseconds since the epoch, or for a Warning Event when it
   * last happened.
   */
  time: number
  source: "change" | "event" | "watch" | "app"
  /**
   * The kind it is about: an Educates kind, the kind a Warning Event is about, `Event` for the
   * Warning Event watch, or `Context` for the summary line.
   */
  kind: string
  /** The name of what it is about, or "" for a watch. */
  name: string
  text: string
  /** The group it is drawn in, or none for an entry without a phase, drawn in the plain style. */
  group: PhaseGroup | undefined
  /** The ids of the nodes it relates to: its own and the nodes above it. */
  nodes: readonly string[]
}

/** A Warning Event a node's Events tab lists. */
export interface WarningEvent {
  /** Its namespace and name. */
  id: string
  /** When it last happened, in milliseconds since the epoch. */
  time: number
  reason: string
  /** The kind and name of what it is about. */
  kind: string
  name: string
  message: string
  /** How many times it happened. */
  count: number
}

/** What the cluster holds, as the watches report it, and the selectors the views draw from. */
export interface Store {
  /** Applies a kind's list: the first seeds the store. */
  applyList(kind: EducatesKind, objects: readonly KubeObject[]): void
  /** Applies one watch event of a kind. */
  applyEvent(kind: EducatesKind, event: WatchEvent): void
  /** Applies the Warning Events' list: the first holds those still in the cluster at launch. */
  applyWarningList(events: readonly KubeEvent[]): void
  /** Applies one event of the Warning Event watch. */
  applyWarningChange(change: KubeEventChange): void
  /** Applies the state of a watch. */
  applyWatchState(kind: WatchKind, state: WatchState): void
  /** Each watch's state, in the order the watches first reported one. */
  watches(): readonly WatchStatus[]
  /**
   * Whether the context has an Educates 4 install, which it has when the server has the
   * EducatesClusterConfig resource type: unknown until that kind's list is in or its watch says
   * the type is not installed.
   */
  install(): "installed" | "not-installed" | "unknown"
  /** The tree of portals, environments and sessions. */
  tree(): ResourceTree
  /** The details of the node `id` names, by its kind and name, or null when it holds none. */
  details(id: string): NodeDetails | null
  /** The object the node `id` names, whole, as the watches last reported it, or null when it holds none. */
  object(id: string): KubeObject | null
  /**
   * The pods of the node `id` names: a portal's or an environment's namespace, or a session's
   * workshop pod in its environment's namespace and the pods of its own. None for other nodes.
   */
  podScopes(id: string): PodScope[]
  /** The installer resources, as the health strip and its details show them. */
  health(): Health
  /**
   * The Warning Events that belong to the node `id` names, newest first: those about it, and
   * those in the namespaces it owns.
   */
  events(id: string): WarningEvent[]
  /**
   * The activity stream since launch, or since the last reset, oldest first. Following the node
   * `followed` keeps the entries that relate to it or to any node below it.
   */
  stream(followed?: string): readonly StreamEntry[]
  /**
   * Starts over for the context `context`, as a context switch does: every object, watch state,
   * Warning Event and stream entry goes, and the next first lists are a baseline again, summed up
   * in a line that names it after the Events still in that cluster. It tells the listener, which
   * it keeps.
   */
  reset(context: string): void
  /**
   * Calls `listener` after each change to what the store holds, with what it reports: nothing for
   * a kind's first list, which seeds the store, nor for a watch's state or a Warning Event. A
   * document that changes nothing calls it not at all. The store has one listener: this one
   * replaces any before it.
   */
  listen(listener: (changes: readonly ResourceChange[]) => void): void
}

/** The health strip's node id: no kind's, so no other node's id clashes with it. */
export const HEALTH = "Health"
/** The Portals root's node id. Every node but the roots, the group and the strip has its kind and name for its id. */
export const PORTALS_ROOT = "Portals"
/** The id of the group of environments without a portal, which sits between the two roots. */
export const WITHOUT_PORTAL = "WithoutPortal"
/** The Workshops root's node id. */
export const WORKSHOPS_ROOT = "Workshops"

/** The groups of the Educates resources. */
const EDUCATES_GROUPS = ["training.educates.dev", "config.educates.dev", "platform.educates.dev"]
/** session-manager's namespace, whose other Warning Events belong to the health strip. */
const EDUCATES_NAMESPACE = "educates"

const PORTAL_LABEL = "training.educates.dev/portal.name"
const ENVIRONMENT_LABEL = "training.educates.dev/environment.name"
/** The label of a session's workshop pod, naming the session. */
const SESSION_LABEL = "training.educates.dev/session.name"

/** The kind a node's id starts with, or undefined for an id that names none. */
function kindOf(text: string): EducatesKind | undefined {
  switch (text) {
    case "TrainingPortal":
    case "WorkshopEnvironment":
    case "WorkshopSession":
    case "WorkshopAllocation":
    case "Workshop":
      return text
    default:
      return undefined
  }
}

function byName<T extends { name: string }>(a: T, b: T) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/** Whether two versions of an object hold the same: the same resource version, or the same JSON. */
function same(a: KubeObject, b: KubeObject) {
  const versionA = a.metadata?.resourceVersion
  const versionB = b.metadata?.resourceVersion
  if (versionA !== undefined && versionB !== undefined) {
    return versionA === versionB
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

function phaseOf(object: KubeObject) {
  return object.status?.educates?.phase
}

/** The phases a node's sessions are counted in, in the order they're shown; any other comes after. */
const SESSION_PHASES = ["Available", "Allocating", "Allocated", "Stopping", "Pending", "Failed", "Running"]

/** How many sessions are in each phase, leaving out the phases none is in. */
function countByPhase(sessions: readonly KubeObject[]): SessionCount[] {
  const counted = new Map<string, number>()
  // A session with no phase yet is counted under "", which no phase is.
  for (const session of sessions) {
    const key = phaseOf(session) ?? ""
    counted.set(key, (counted.get(key) ?? 0) + 1)
  }
  const others = [...counted.keys()].filter((key) => key !== "" && !SESSION_PHASES.includes(key)).sort()
  const counts: SessionCount[] = []
  for (const key of [...SESSION_PHASES, ...others, ""]) {
    const count = counted.get(key) ?? 0
    if (count > 0) {
      counts.push({ phase: key === "" ? undefined : key, count })
    }
  }
  return counts
}

/** The installer resources' kinds, in the order the health strip shows them. */
const INSTALLER_KINDS: readonly InstallerKind[] = [
  "EducatesClusterConfig",
  "SecretsManager",
  "SessionManager",
  "LookupService",
]

/** The EducatesClusterConfig conditions that say whether the cluster's services are ready. */
const SERVICES = ["CertificatesReady", "IngressReady", "DNSReady", "PolicyEnforcementReady"]

function installerCondition(condition: Condition): InstallerCondition {
  return {
    type: condition.type ?? "",
    status: condition.status,
    group: conditionGroup(condition.status),
    reason: condition.reason,
    message: condition.message,
    lastTransitionTime: condition.lastTransitionTime,
  }
}

/** The status of the installer resource of `kind`, or of none when `object` is undefined. */
function installerStatus(kind: InstallerKind, object: KubeObject | undefined): InstallerStatus {
  const status = object?.status
  const conditions = (status?.conditions ?? []).map(installerCondition)
  const ready = conditions.find((condition) => condition.type === "Ready")
  return {
    kind,
    object,
    phase: status?.phase,
    group: ready?.group ?? "unknown",
    conditions,
    installedVersion: status?.installedVersion,
  }
}

/** The most entries the stream keeps: the oldest go first. */
export const STREAM_LIMIT = 10_000

/** One change to what the store holds, with the object before and after it. */
interface Applied {
  change: ResourceChange
  before: KubeObject | undefined
  after: KubeObject | undefined
}

/** The kind of an installer resource, or undefined for a kind that isn't one. */
function installerKind(kind: EducatesKind): InstallerKind | undefined {
  switch (kind) {
    case "EducatesClusterConfig":
    case "SecretsManager":
    case "SessionManager":
    case "LookupService":
      return kind
    default:
      return undefined
  }
}

/** Whether `kind` is an installer resource's, which the health strip shows. */
function isInstaller(kind: EducatesKind) {
  return installerKind(kind) !== undefined
}

/**
 * The group an object of `kind` is drawn in, as the tree and the strip draw it: an installer
 * resource's `Ready` condition's, another kind's phase's, or none for a workshop, which has no
 * phase.
 */
function groupOf(kind: EducatesKind, object: KubeObject): PhaseGroup | undefined {
  const installer = installerKind(kind)
  if (installer !== undefined) {
    return installerStatus(installer, object).group
  }
  return kind === "Workshop" ? undefined : phaseGroup(phaseOf(object))
}

/** An installer condition's change, as the stream says it: its statuses, then its reason and message. */
function conditionText(type: string, was: string | undefined, now: Condition | undefined) {
  const text = `condition ${type} ${was ?? NONE} → ${now?.status ?? NONE}`
  const why = [now?.reason, now?.message].filter((part) => part !== undefined && part !== "")
  return why.length > 0 ? `${text}: ${why.join(" · ")}` : text
}

/**
 * What an installer resource's change says in the stream: its phase change, then each condition
 * whose status changed, in its status's order, then those it no longer reports.
 */
function installerChanges(before: KubeObject, after: KubeObject): { text: string; group: PhaseGroup | undefined }[] {
  const changes: { text: string; group: PhaseGroup | undefined }[] = []
  const was = before.status?.phase
  const now = after.status?.phase
  if (was !== now) {
    changes.push({ text: `phase ${was ?? NONE} → ${now ?? NONE}`, group: undefined })
  }
  const old = before.status?.conditions ?? []
  const conditions = after.status?.conditions ?? []
  for (const condition of conditions) {
    const type = condition.type ?? ""
    const previous = old.find((candidate) => (candidate.type ?? "") === type)
    if (previous?.status !== condition.status) {
      changes.push({ text: conditionText(type, previous?.status, condition), group: conditionGroup(condition.status) })
    }
  }
  for (const condition of old) {
    const type = condition.type ?? ""
    if (!conditions.some((candidate) => (candidate.type ?? "") === type)) {
      changes.push({ text: conditionText(type, condition.status, undefined), group: conditionGroup(undefined) })
    }
  }
  return changes
}

/** Every kind the store holds: a record, so that the type checker finds a kind left out. */
const HELD_KINDS: Record<EducatesKind, true> = {
  TrainingPortal: true,
  WorkshopEnvironment: true,
  WorkshopSession: true,
  WorkshopAllocation: true,
  Workshop: true,
  EducatesClusterConfig: true,
  SecretsManager: true,
  SessionManager: true,
  LookupService: true,
}
const KINDS = Object.keys(HELD_KINDS) as EducatesKind[]

/** A session's namespace, `<environment>-<spec.session.id>`, when it has both. */
function sessionNamespace(session: KubeObject) {
  const environment = session.metadata?.labels?.[ENVIRONMENT_LABEL]
  const id = session.spec?.session?.id
  return environment !== undefined && id !== undefined ? `${environment}-${id}` : undefined
}

/** A Warning Event as its node's Events tab lists it. */
function warningOf(event: KubeEvent): WarningEvent {
  const when =
    event.series?.lastObservedTime ??
    event.lastTimestamp ??
    event.eventTime ??
    event.firstTimestamp ??
    event.metadata?.creationTimestamp
  const time = when === undefined ? Number.NaN : Date.parse(when)
  return {
    id: `${event.metadata?.namespace ?? ""}/${event.metadata?.name ?? ""}`,
    time: Number.isNaN(time) ? Date.now() : time,
    reason: event.reason ?? "",
    kind: event.involvedObject?.kind ?? "",
    name: event.involvedObject?.name ?? "",
    message: event.message ?? "",
    count: event.series?.count ?? event.count ?? 1,
  }
}

/** What a Warning Event says in the stream: its reason, with its count once it has happened again, then its message. */
function warningText(warning: WarningEvent) {
  const reason = warning.count > 1 ? `${warning.reason} ×${warning.count}` : warning.reason
  return [reason, warning.message].filter((part) => part !== "").join(": ")
}

/** A Warning Event the store keeps: it belongs to a node. */
interface KeptWarning {
  warning: WarningEvent
  resourceVersion: string | undefined
  /** Its node's id, then the ids above it, as a stream entry's. */
  nodes: readonly string[]
}

/** The portal an environment belongs to: its owner TrainingPortal, or else its portal label. */
function portalOf(environment: KubeObject) {
  const owner = environment.metadata?.ownerReferences?.find((reference) => reference.kind === "TrainingPortal")
  return owner?.name ?? environment.metadata?.labels?.[PORTAL_LABEL]
}

/**
 * A store of what the context `launched` holds, which its stream's summary line names, until a
 * reset names another.
 */
export function createStore(launched = ""): Store {
  let context = launched
  const held = new Map<EducatesKind, Map<string, KubeObject>>()
  /** The kinds whose first list is in: a kind's first list is its baseline. */
  const listedKinds = new Set<EducatesKind>()
  const watchStates = new Map<WatchKind, WatchState>()
  const entries: StreamEntry[] = []
  let nextSeq = 0
  /** The Warning Events kept, by their namespace and name. */
  const warnings = new Map<string, KeptWarning>()
  /** Whether the Warning Events' first list is in, or their watch failed before it was. */
  let warningsSettled = false
  /** Whether the stream has its summary line. */
  let summarized = false
  /** The kinds whose watch failed and hasn't recovered, each with its failures since it last did. */
  const failures = new Map<WatchKind, number>()
  let listener: (changes: readonly ResourceChange[]) => void = () => {}

  function record(entry: Omit<StreamEntry, "seq" | "time">, time = Date.now()) {
    if (entries.length >= STREAM_LIMIT) {
      entries.shift()
    }
    entries.push({
      seq: nextSeq++,
      time,
      source: entry.source,
      kind: entry.kind,
      name: entry.name,
      text: entry.text,
      group: entry.group,
      nodes: entry.nodes,
    })
  }

  /**
   * Writes a watch's failure or a failed retry to the stream, or its recovery, as its state says,
   * and a resource type the server doesn't have once, then its install when it comes.
   */
  function reportWatch(kind: WatchKind, state: WatchState, before: WatchState | undefined) {
    const entry = (text: string, group: PhaseGroup) =>
      record({ source: "watch", kind, name: "", text, group, nodes: [HEALTH] })
    const wasMissing = before?.state === "not-installed"
    if (state.state === "not-installed") {
      if (!wasMissing) {
        entry("resource type not installed, looking again every 30s", "unknown")
      }
    } else if (state.state === "live" && wasMissing) {
      entry("resource type installed", "ready")
    } else if (state.state === "retrying") {
      const failed = failures.get(kind) ?? 0
      const wait = Math.max(0, Math.round((state.nextAttempt - Date.now()) / 1000))
      const what = failed === 0 ? "watch failed" : `retry ${failed} failed`
      // The wait comes before kubectl's error, which can be long enough to be cut where the pane ends.
      entry(`${what}, retrying in ${wait}s: ${state.error}`, "failed")
      failures.set(kind, failed + 1)
    } else if (state.state === "live" && failures.has(kind)) {
      recovered(kind)
    }
  }

  /** Writes that a kind's failed watch is back. */
  function recovered(kind: WatchKind) {
    failures.delete(kind)
    record({ source: "watch", kind, name: "", text: "watch recovered", group: "ready", nodes: [HEALTH] })
  }

  /**
   * Writes the summary line once every kind's first list is in, and the Warning Events' first list,
   * which it follows, unless their watch failed before it.
   */
  function summarizeOnce() {
    if (!summarized && warningsSettled && KINDS.every((kind) => listedKinds.has(kind))) {
      summarized = true
      summarize()
    }
  }

  /** The summary line of what the first lists held. */
  function summarize() {
    const counts = [
      plural(objectsOf("TrainingPortal").length, "portal"),
      plural(objectsOf("WorkshopEnvironment").length, "environment"),
      plural(objectsOf("WorkshopSession").length, "session"),
      plural(objectsOf("Workshop").length, "workshop"),
    ]
    record({ source: "app", kind: "Context", name: context, text: counts.join(" · "), group: undefined, nodes: [] })
  }

  /** The objects of `kind`, which an object put in or taken out changes. */
  function heldOf(kind: EducatesKind) {
    let objects = held.get(kind)
    if (!objects) {
      objects = new Map()
      held.set(kind, objects)
    }
    return objects
  }

  /** The object of `kind` named `name`, if the store holds it. */
  function objectNamed(kind: EducatesKind, name: string) {
    return held.get(kind)?.get(name)
  }

  /**
   * Puts an object in the store, and says how that changed it, or null when it didn't. A portal's
   * inline credentials are masked first: the store never holds them.
   */
  function put(kind: EducatesKind, given: KubeObject): Applied | null {
    const object = kind === "TrainingPortal" ? withoutInlineSecrets(given) : given
    const objects = heldOf(kind)
    const name = nameOf(object)
    const before = objects.get(name)
    if (before && same(before, object)) {
      return null
    }
    objects.set(name, object)
    return { change: { change: before ? "changed" : "created", kind, name }, before, after: object }
  }

  /** Takes an object out of the store, and says so, or null when it held none of that name. */
  function remove(kind: EducatesKind, name: string): Applied | null {
    const objects = heldOf(kind)
    const before = objects.get(name)
    if (!before) {
      return null
    }
    objects.delete(name)
    return { change: { change: "deleted", kind, name }, before, after: undefined }
  }

  /**
   * Whether an environment that names the portal `portal` goes in the group of environments
   * without a portal: when it names none, or one the store doesn't hold once the portals' first
   * list is in. Until then, one that names a portal is taken to belong to it.
   */
  function withoutPortal(portal: string | undefined) {
    return portal === undefined || (listedKinds.has("TrainingPortal") && !objectNamed("TrainingPortal", portal))
  }

  /**
   * The portal a session, or its allocation, belongs to: its environment's, or else the portal its
   * own label names.
   */
  function sessionPortal(object: KubeObject) {
    const labels = object.metadata?.labels
    const environment = labels?.[ENVIRONMENT_LABEL]
    const owner = environment === undefined ? undefined : objectNamed("WorkshopEnvironment", environment)
    return owner ? portalOf(owner) : labels?.[PORTAL_LABEL]
  }

  /**
   * The ids of the nodes above an environment that names the portal `portal`: the portal's and
   * the Portals root's, or the group's.
   */
  function aboveEnvironment(portal: string | undefined): string[] {
    if (portal === undefined || withoutPortal(portal)) {
      return [WITHOUT_PORTAL]
    }
    return [nodeIdOf("TrainingPortal", portal), PORTALS_ROOT]
  }

  /**
   * The ids of the nodes an object of `kind` relates to: its own, then the nodes above it in the
   * tree up to its root or the group. An allocation is shown with its session, so it relates to
   * the session's nodes, and an installer resource with the health strip.
   */
  function nodesOf(kind: EducatesKind, object: KubeObject): string[] {
    if (isInstaller(kind)) {
      return [HEALTH]
    }
    const name = nameOf(object)
    const labels = object.metadata?.labels
    switch (kind) {
      case "TrainingPortal":
        return [nodeIdOf(kind, name), PORTALS_ROOT]
      case "Workshop":
        return [nodeIdOf(kind, name), WORKSHOPS_ROOT]
      case "WorkshopEnvironment":
        return [nodeIdOf(kind, name), ...aboveEnvironment(portalOf(object))]
      case "WorkshopSession":
      case "WorkshopAllocation": {
        const session = kind === "WorkshopAllocation" ? (labels?.[SESSION_LABEL] ?? name) : name
        const environment = labels?.[ENVIRONMENT_LABEL]
        const portal = sessionPortal(object)
        return [
          nodeIdOf("WorkshopSession", session),
          ...(environment === undefined ? [] : [nodeIdOf("WorkshopEnvironment", environment)]),
          ...(environment === undefined && portal === undefined ? [] : aboveEnvironment(portal)),
        ]
      }
      default:
        return [nodeIdOf(kind, name)]
    }
  }

  function install(): "installed" | "not-installed" | "unknown" {
    if (watchStates.get("EducatesClusterConfig")?.state === "not-installed") {
      return "not-installed"
    }
    return listedKinds.has("EducatesClusterConfig") ? "installed" : "unknown"
  }

  /**
   * Writes what a change did to the stream: its creation, its phase changing, or its deletion.
   * A context with no Educates 4 install, such as an Educates 3.x cluster that has the training
   * resource types, has none to write.
   */
  function report(kind: EducatesKind, applied: Applied) {
    const { before, after } = applied
    const object = after ?? before
    if (!object || install() === "not-installed") {
      return
    }
    const nodes = nodesOf(kind, object)
    const entry = (text: string, group: PhaseGroup | undefined) =>
      record({ source: "change", kind, name: nameOf(object), text, group, nodes })
    if (!before) {
      // One found by a list after a reconnect can have a phase already.
      const phase = isInstaller(kind) ? object.status?.phase : phaseOf(object)
      entry(phase === undefined ? "created" : `created in phase ${phase}`, groupOf(kind, object))
      return
    }
    if (!after) {
      entry("deleted", undefined)
      return
    }
    if (isInstaller(kind)) {
      // A phase change is drawn in the resource's group, as the strip draws it.
      for (const change of installerChanges(before, after)) {
        entry(change.text, change.group ?? groupOf(kind, after))
      }
      return
    }
    const was = phaseOf(before)
    const now = phaseOf(after)
    if (was !== now) {
      const message = after.status?.educates?.message
      const text = `phase ${was ?? NONE} → ${now ?? NONE}`
      entry(message === undefined || message === "" ? text : `${text}: ${message}`, groupOf(kind, after))
    }
  }

  function objectsOf(kind: EducatesKind): KubeObject[] {
    return [...(held.get(kind)?.values() ?? [])]
  }

  /**
   * The nodes a Warning Event belongs to, its own first, or null when it belongs to none: the node
   * of the Educates resource it is about; or the session, environment or portal whose namespace
   * it is in, a session's workshop Deployment and pod in its environment's namespace being the
   * session's; or the health strip for the rest of `educates`.
   */
  function warningNodes(event: KubeEvent): readonly string[] | null {
    const about = event.involvedObject
    const group = about?.apiVersion?.split("/")[0] ?? ""
    const kind = EDUCATES_GROUPS.includes(group) ? KINDS.find((candidate) => candidate === about?.kind) : undefined
    if (kind !== undefined) {
      const object = objectNamed(kind, about?.name ?? "")
      return object ? nodesOf(kind, object) : null
    }
    const namespace = event.metadata?.namespace ?? about?.namespace
    const sessions = objectsOf("WorkshopSession")
    const session = sessions.find((candidate) => sessionNamespace(candidate) === namespace)
    if (session) {
      return nodesOf("WorkshopSession", session)
    }
    const environment = namespace === undefined ? undefined : objectNamed("WorkshopEnvironment", namespace)
    if (environment) {
      const name = about?.name ?? ""
      const workshop =
        about?.kind === "Deployment" || about?.kind === "Pod"
          ? sessionsOf(nameOf(environment), sessions)
              .filter((candidate) => name === nameOf(candidate) || name.startsWith(`${nameOf(candidate)}-`))
              // The longest name wins, should one session's name start another's.
              .sort((a, b) => nameOf(b).length - nameOf(a).length)[0]
          : undefined
      return workshop ? nodesOf("WorkshopSession", workshop) : nodesOf("WorkshopEnvironment", environment)
    }
    const portal = objectsOf("TrainingPortal").find((candidate) => candidate.status?.educates?.namespace === namespace)
    if (portal) {
      return nodesOf("TrainingPortal", portal)
    }
    return namespace === EDUCATES_NAMESPACE ? [HEALTH] : null
  }

  /**
   * Keeps a Warning Event that belongs to a node, or lets go of one that belongs to none. Says
   * whether that changed what the store keeps, and gives the Event to report when it is new or
   * its count rose.
   */
  function keepWarning(event: KubeEvent): { changed: boolean; report: KeptWarning | undefined } {
    const warning = warningOf(event)
    const before = warnings.get(warning.id)
    const resourceVersion = event.metadata?.resourceVersion
    if (before && resourceVersion !== undefined && before.resourceVersion === resourceVersion) {
      return { changed: false, report: undefined }
    }
    const nodes = warningNodes(event)
    if (!nodes) {
      return { changed: warnings.delete(warning.id), report: undefined }
    }
    const kept: KeptWarning = { warning, resourceVersion, nodes }
    warnings.set(warning.id, kept)
    return { changed: true, report: !before || warning.count > before.warning.count ? kept : undefined }
  }

  /** Writes a Warning Event to the stream, at the time it last happened. */
  function reportWarning(kept: KeptWarning) {
    const { warning, nodes } = kept
    // Drawn in the theme's warning colour, as the progressing phases are.
    record(
      { source: "event", kind: warning.kind, name: warning.name, text: warningText(warning), group: "progressing", nodes },
      warning.time,
    )
  }

  function sessionNode(session: KubeObject): SessionNode {
    const name = nameOf(session)
    const phase = phaseOf(session)
    return { id: nodeIdOf("WorkshopSession", name), name, phase, group: phaseGroup(phase) }
  }

  /** The sessions of the environment `name`, from those given. */
  function sessionsOf(name: string, sessions: readonly KubeObject[]) {
    return sessions.filter((session) => session.metadata?.labels?.[ENVIRONMENT_LABEL] === name)
  }

  /** The environments of the portal `name`, from those given. */
  function environmentsOf(name: string, environments: readonly KubeObject[]) {
    return environments.filter((environment) => portalOf(environment) === name)
  }

  function environmentNode(environment: KubeObject, sessions: readonly KubeObject[]): EnvironmentNode {
    const name = nameOf(environment)
    const nodes = sessionsOf(name, sessions)
      .map(sessionNode)
      .sort(byName)
    const phase = phaseOf(environment)
    const counted = (accepts: (phase: string | undefined) => boolean) =>
      nodes.filter((session) => accepts(session.phase)).length
    return {
      id: nodeIdOf("WorkshopEnvironment", name),
      name,
      phase,
      group: phaseGroup(phase),
      workshop: environment.spec?.workshop?.name ?? "",
      capacity: environment.status?.educates?.capacity,
      allocated: counted((phase) => phase === "Allocated"),
      available: counted((phase) => phase === "Available"),
      starting: counted((phase) => phase === undefined || phase === "Pending" || phase === "Allocating"),
      sessions: nodes,
    }
  }

  function tree(): ResourceTree {
    const environments = objectsOf("WorkshopEnvironment")
    const sessions = objectsOf("WorkshopSession")
    const portals = objectsOf("TrainingPortal").map((portal): PortalNode => {
      const name = nameOf(portal)
      const phase = phaseOf(portal)
      return {
        id: nodeIdOf("TrainingPortal", name),
        name,
        phase,
        group: phaseGroup(phase),
        environments: environmentsOf(name, environments)
          .map((environment) => environmentNode(environment, sessions))
          .sort(byName),
      }
    })
    const workshops = objectsOf("Workshop").map(
      (workshop): WorkshopNode => ({
        id: nodeIdOf("Workshop", nameOf(workshop)),
        name: nameOf(workshop),
        title: workshop.spec?.title,
      }),
    )
    const environmentsWithoutPortal = environments
      .filter((environment) => withoutPortal(portalOf(environment)))
      .map((environment) => environmentNode(environment, sessions))
      .sort(byName)
    return { portals: portals.sort(byName), environmentsWithoutPortal, workshops: workshops.sort(byName) }
  }

  function portalDetails(portal: KubeObject): PortalDetails {
    const name = nameOf(portal)
    const environments = environmentsOf(name, objectsOf("WorkshopEnvironment"))
    const sessions = objectsOf("WorkshopSession")
    const phase = phaseOf(portal)
    const educates = portal.status?.educates
    return {
      kind: "TrainingPortal",
      name,
      phase,
      group: phaseGroup(phase),
      message: educates?.message,
      url: educates?.url,
      namespace: educates?.namespace,
      adminSecret: educates?.credentialSecrets?.admin,
      workshops: (portal.spec?.workshops ?? []).map((workshop) => workshop.name ?? ""),
      environments: environments.length,
      sessions: countByPhase(environments.flatMap((environment) => sessionsOf(nameOf(environment), sessions))),
    }
  }

  function environmentDetails(environment: KubeObject): EnvironmentDetails {
    const name = nameOf(environment)
    const phase = phaseOf(environment)
    const educates = environment.status?.educates
    return {
      kind: "WorkshopEnvironment",
      name,
      phase,
      group: phaseGroup(phase),
      message: educates?.message,
      workshop: environment.spec?.workshop?.name,
      portal: portalOf(environment),
      namespace: name,
      capacity: educates?.capacity,
      reserved: educates?.reserved,
      sessions: countByPhase(sessionsOf(name, objectsOf("WorkshopSession"))),
    }
  }

  function allocationDetails(allocation: KubeObject): AllocationDetails {
    const phase = phaseOf(allocation)
    return {
      phase,
      group: phaseGroup(phase),
      message: allocation.status?.educates?.message,
      user: allocation.spec?.session?.user,
    }
  }

  function sessionDetails(session: KubeObject): SessionDetails {
    const name = nameOf(session)
    const phase = phaseOf(session)
    const educates = session.status?.educates
    const environment = session.metadata?.labels?.[ENVIRONMENT_LABEL]
    // The allocation has its session's name.
    const allocation = objectNamed("WorkshopAllocation", name)
    return {
      kind: "WorkshopSession",
      name,
      phase,
      group: phaseGroup(phase),
      message: educates?.message,
      url: educates?.url,
      environment,
      portal: sessionPortal(session),
      workshop: session.spec?.workshop?.name,
      namespace: sessionNamespace(session),
      created: session.metadata?.creationTimestamp,
      allocation: allocation ? allocationDetails(allocation) : undefined,
    }
  }

  function workshopDetails(workshop: KubeObject): WorkshopDetails {
    const name = nameOf(workshop)
    const spec = workshop.spec
    const names = (objects: readonly KubeObject[]) => objects.map(nameOf).sort()
    return {
      kind: "Workshop",
      name,
      title: spec?.title,
      difficulty: spec?.difficulty,
      duration: spec?.duration,
      url: spec?.url,
      portals: names(
        objectsOf("TrainingPortal").filter((portal) =>
          (portal.spec?.workshops ?? []).some((listed) => listed.name === name),
        ),
      ),
      environments: names(
        objectsOf("WorkshopEnvironment").filter((environment) => environment.spec?.workshop?.name === name),
      ),
    }
  }

  /** The kind and object the node `id` names, or null when the store holds none. */
  function lookUp(id: string) {
    const parts = splitNodeId(id)
    const kind = parts ? kindOf(parts.kind) : undefined
    const object = parts && kind !== undefined ? objectNamed(kind, parts.name) : undefined
    return kind !== undefined && object ? { kind, object } : null
  }

  function details(id: string): NodeDetails | null {
    const found = lookUp(id)
    if (!found) {
      return null
    }
    const { kind, object } = found
    switch (kind) {
      case "TrainingPortal":
        return portalDetails(object)
      case "WorkshopEnvironment":
        return environmentDetails(object)
      case "WorkshopSession":
        return sessionDetails(object)
      case "Workshop":
        return workshopDetails(object)
      default:
        return null
    }
  }

  function podScopes(id: string): PodScope[] {
    const node = details(id)
    switch (node?.kind) {
      case "TrainingPortal":
      case "WorkshopEnvironment":
        return node.namespace === undefined ? [] : [{ namespace: node.namespace }]
      case "WorkshopSession": {
        const scopes: PodScope[] = []
        if (node.environment !== undefined) {
          // Its workshop pod, in its environment's namespace, which is the environment's name.
          scopes.push({ namespace: node.environment, selector: `${SESSION_LABEL}=${node.name}` })
        }
        if (node.namespace !== undefined) {
          scopes.push({ namespace: node.namespace })
        }
        return scopes
      }
      default:
        return []
    }
  }

  function health(): Health {
    const resources = INSTALLER_KINDS.map((kind) => installerStatus(kind, objectsOf(kind)[0]))
    const config = resources[0]?.object
    const conditions = resources[0]?.conditions ?? []
    const services = SERVICES.map(
      (type): InstallerCondition =>
        conditions.find((condition) => condition.type === type) ?? installerCondition({ type }),
    )
    const charts = Object.entries(config?.status?.bundledChartVersions ?? {}).map(
      ([chart, version]): ChartVersion => ({ chart, version }),
    )
    return { resources, mode: config?.spec?.mode, services, charts }
  }

  return {
    applyList: (kind, objects) => {
      // A list after a failure is the watch's recovery, which comes before what it finds.
      if (failures.has(kind)) {
        recovered(kind)
      }
      const seeding = !listedKinds.has(kind)
      listedKinds.add(kind)
      const names = new Set(objects.map(nameOf))
      const applied: Applied[] = []
      for (const name of [...heldOf(kind).keys()]) {
        const removed = names.has(name) ? null : remove(kind, name)
        if (removed) {
          applied.push(removed)
        }
      }
      for (const object of objects) {
        const change = put(kind, object)
        if (change) {
          applied.push(change)
        }
      }
      if (seeding) {
        // The first list is the baseline: what it holds was there before the app.
        summarizeOnce()
        listener([])
        return
      }
      for (const each of applied) {
        report(kind, each)
      }
      if (applied.length > 0) {
        listener(applied.map((each) => each.change))
      }
    },
    applyEvent: (kind, event) => {
      const applied = event.type === "DELETED" ? remove(kind, nameOf(event.object)) : put(kind, event.object)
      if (applied) {
        report(kind, applied)
        listener([applied.change])
      }
    },
    applyWarningList: (events) => {
      if (failures.has("Event")) {
        recovered("Event")
      }
      const listed = new Set(events.map((event) => warningOf(event).id))
      let changed = false
      for (const id of [...warnings.keys()]) {
        if (!listed.has(id)) {
          warnings.delete(id)
          changed = true
        }
      }
      const reports: KeptWarning[] = []
      for (const event of events) {
        const kept = keepWarning(event)
        changed = changed || kept.changed
        if (kept.report) {
          reports.push(kept.report)
        }
      }
      // The Events still in the cluster at launch, or come while the watch was down, as they happened.
      for (const kept of reports.sort((a, b) => a.warning.time - b.warning.time)) {
        reportWarning(kept)
      }
      const first = !warningsSettled
      warningsSettled = true
      summarizeOnce()
      if (first || changed) {
        listener([])
      }
    },
    applyWarningChange: (change) => {
      if (change.type === "DELETED") {
        if (warnings.delete(warningOf(change.object).id)) {
          listener([])
        }
        return
      }
      const kept = keepWarning(change.object)
      if (kept.report) {
        reportWarning(kept.report)
      }
      if (kept.changed) {
        listener([])
      }
    },
    applyWatchState: (kind, state) => {
      const before = watchStates.get(kind)
      watchStates.set(kind, state)
      if (kind === "Event" && (state.state === "retrying" || state.state === "not-installed")) {
        // The summary line doesn't wait for Events that can't be listed.
        warningsSettled = true
        summarizeOnce()
      }
      reportWatch(kind, state, before)
      listener([])
    },
    watches: () => [...watchStates].map(([kind, state]) => ({ kind, state })),
    install,
    tree,
    details,
    object: (id) => lookUp(id)?.object ?? null,
    podScopes,
    health,
    events: (id) =>
      [...warnings.values()]
        .filter((kept) => kept.nodes[0] === id)
        .map((kept) => kept.warning)
        .sort((a, b) => b.time - a.time),
    stream: (followed) =>
      followed === undefined ? [...entries] : entries.filter((entry) => entry.nodes.includes(followed)),
    reset: (next) => {
      context = next
      held.clear()
      listedKinds.clear()
      watchStates.clear()
      failures.clear()
      warnings.clear()
      // The next context's summary line waits for its own first lists, its Events' included.
      warningsSettled = false
      summarized = false
      // The entries' places go on rising, so none is used twice.
      entries.length = 0
      listener([])
    },
    listen: (next) => {
      listener = next
    },
  }
}
