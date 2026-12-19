import { type Kind, type KubeObject, nameOf, type WatchEvent } from "../sources/kube.ts"
import { type PhaseGroup, phaseGroup } from "./phase.ts"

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

/** The explorer's tree: the Portals root's portals, sorted by name at every level. */
export interface Tree {
  portals: PortalNode[]
}

/** One object the store took in, changed or let go of. */
export interface Change {
  change: "created" | "changed" | "deleted"
  kind: Kind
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

/** A kind's watch and its state. */
export interface WatchStatus {
  kind: Kind
  state: WatchState
}

/** What the cluster holds, as the watches report it, and the selectors the views draw from. */
export interface Store {
  /** Applies a kind's list: the first seeds the store. */
  applyList(kind: Kind, objects: readonly KubeObject[]): void
  /** Applies one watch event of a kind. */
  applyEvent(kind: Kind, event: WatchEvent): void
  /** Applies the state of a kind's watch. */
  applyWatchState(kind: Kind, state: WatchState): void
  /** Each watch's state, in the order the watches first reported one. */
  watches(): readonly WatchStatus[]
  /**
   * Whether the context has an Educates 4 install, which it has when the server has the
   * EducatesClusterConfig resource type: unknown until that kind's list is in or its watch says
   * the type is not installed.
   */
  install(): "installed" | "not-installed" | "unknown"
  /** The tree of portals, environments and sessions. */
  tree(): Tree
  /**
   * Calls `listener` after each change to what the store holds, with what it reports: nothing for
   * a kind's first list, which seeds the store, nor for a watch's state. A document that changes
   * nothing calls it not at all. The store has one listener: this one replaces any before it.
   */
  listen(listener: (changes: readonly Change[]) => void): void
}

const PORTAL_LABEL = "training.educates.dev/portal.name"
const ENVIRONMENT_LABEL = "training.educates.dev/environment.name"

/** A node's id: its kind and name. */
function idOf(kind: Kind, name: string) {
  return `${kind}/${name}`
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

/** The portal an environment belongs to: its owner TrainingPortal, or else its portal label. */
function portalOf(environment: KubeObject) {
  const owner = environment.metadata?.ownerReferences?.find((reference) => reference.kind === "TrainingPortal")
  return owner?.name ?? environment.metadata?.labels?.[PORTAL_LABEL]
}

export function createStore(): Store {
  const held = new Map<Kind, Map<string, KubeObject>>()
  const watchStates = new Map<Kind, WatchState>()
  let listener: (changes: readonly Change[]) => void = () => {}

  function heldOf(kind: Kind) {
    let objects = held.get(kind)
    if (!objects) {
      objects = new Map()
      held.set(kind, objects)
    }
    return objects
  }

  /** Puts an object in the store, and says how that changed it, or null when it didn't. */
  function put(kind: Kind, object: KubeObject): Change | null {
    const objects = heldOf(kind)
    const name = nameOf(object)
    const before = objects.get(name)
    if (before && same(before, object)) {
      return null
    }
    objects.set(name, object)
    return { change: before ? "changed" : "created", kind, name }
  }

  /** Takes an object out of the store, and says so, or null when it held none of that name. */
  function remove(kind: Kind, name: string): Change | null {
    return heldOf(kind).delete(name) ? { change: "deleted", kind, name } : null
  }

  function objectsOf(kind: Kind): KubeObject[] {
    return [...(held.get(kind)?.values() ?? [])]
  }

  function sessionNode(session: KubeObject): SessionNode {
    const name = nameOf(session)
    const phase = phaseOf(session)
    return { id: idOf("WorkshopSession", name), name, phase, group: phaseGroup(phase) }
  }

  function environmentNode(environment: KubeObject, sessions: readonly KubeObject[]): EnvironmentNode {
    const name = nameOf(environment)
    const nodes = sessions
      .filter((session) => session.metadata?.labels?.[ENVIRONMENT_LABEL] === name)
      .map(sessionNode)
      .sort(byName)
    const phase = phaseOf(environment)
    const counted = (accepts: (phase: string | undefined) => boolean) =>
      nodes.filter((session) => accepts(session.phase)).length
    return {
      id: idOf("WorkshopEnvironment", name),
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

  function tree(): Tree {
    const environments = objectsOf("WorkshopEnvironment")
    const sessions = objectsOf("WorkshopSession")
    const portals = objectsOf("TrainingPortal").map((portal): PortalNode => {
      const name = nameOf(portal)
      const phase = phaseOf(portal)
      return {
        id: idOf("TrainingPortal", name),
        name,
        phase,
        group: phaseGroup(phase),
        environments: environments
          .filter((environment) => portalOf(environment) === name)
          .map((environment) => environmentNode(environment, sessions))
          .sort(byName),
      }
    })
    return { portals: portals.sort(byName) }
  }

  return {
    applyList: (kind, objects) => {
      const seeding = !held.has(kind)
      const listed = new Set(objects.map(nameOf))
      const changes: Change[] = []
      for (const name of [...heldOf(kind).keys()]) {
        const change = listed.has(name) ? null : remove(kind, name)
        if (change) {
          changes.push(change)
        }
      }
      for (const object of objects) {
        const change = put(kind, object)
        if (change) {
          changes.push(change)
        }
      }
      if (seeding) {
        listener([])
      } else if (changes.length > 0) {
        listener(changes)
      }
    },
    applyEvent: (kind, event) => {
      const change = event.type === "DELETED" ? remove(kind, nameOf(event.object)) : put(kind, event.object)
      if (change) {
        listener([change])
      }
    },
    applyWatchState: (kind, state) => {
      watchStates.set(kind, state)
      listener([])
    },
    watches: () => [...watchStates].map(([kind, state]) => ({ kind, state })),
    install: () => {
      if (watchStates.get("EducatesClusterConfig")?.state === "not-installed") {
        return "not-installed"
      }
      return held.has("EducatesClusterConfig") ? "installed" : "unknown"
    },
    tree,
    listen: (next) => {
      listener = next
    },
  }
}
