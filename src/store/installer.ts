/**
 * The installer resources, EducatesClusterConfig, SecretsManager, SessionManager and
 * LookupService, as the health strip and the stream show them.
 */

import type { Condition, EducatesKind, KubeObject } from "../sources/kube.ts"
import { NONE } from "../words.ts"
import { conditionGroup, type PhaseGroup } from "./phase.ts"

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
export function installerStatus(kind: InstallerKind, object: KubeObject | undefined): InstallerStatus {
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

/** The kind of an installer resource, or undefined for a kind that isn't one. */
export function installerKind(kind: EducatesKind): InstallerKind | undefined {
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
export function isInstaller(kind: EducatesKind) {
  return installerKind(kind) !== undefined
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
export function installerChanges(before: KubeObject, after: KubeObject): { text: string; group: PhaseGroup | undefined }[] {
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

/**
 * What the health strip and its details show of the installer resources, `objectOf` giving the
 * one the cluster holds of a kind, if any.
 */
export function healthOf(objectOf: (kind: InstallerKind) => KubeObject | undefined): Health {
  const resources = INSTALLER_KINDS.map((kind) => installerStatus(kind, objectOf(kind)))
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
