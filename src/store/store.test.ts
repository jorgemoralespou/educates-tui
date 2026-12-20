import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "./store.ts"

/** Plays a recorded scenario through the sources into a store, up to the end of the lists. */
async function watching(name: string) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore()
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { runner, scenario, store }
}

/** The first recorded document of `watch` in the scenario `name`, to make others from. */
function recordedFrom(name: string, watch: string) {
  const document = playScenario(createFakeRunner(), name).documents.find((candidate) => candidate.watch === watch)
  assert.ok(document, `${name} records a document of ${watch}`)
  return document
}

describe("the store's changes", () => {
  /** Plays a scenario into a store whose listener records each notification's changes. */
  async function listening(name: string) {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, name)
    const store = createStore()
    const notified: string[][] = []
    store.listen((changes) =>
      notified.push(changes.map((change) => `${change.change} ${change.kind}/${change.name}`)),
    )
    startSources({ runner, context: scenario.context, store })
    await flush()
    /** The notifications since the lists were in. */
    const seeded = notified.length
    return { scenario, store, notified, since: () => notified.slice(seeded) }
  }

  test("each kind's first list seeds the store and notifies, reporting nothing", async () => {
    const { store, notified } = await listening("healthy-install")
    assert.ok(notified.length > 0)
    assert.ok(notified.every((changes) => changes.length === 0))
    assert.equal(store.tree().portals[0]?.environments.length, 11)
  })

  test("a replayed ADDED event for an object held unchanged changes nothing", async () => {
    const { scenario, store, since } = await listening("healthy-install")
    const before = store.tree()
    scenario.release()
    assert.deepEqual(since(), [])
    assert.deepEqual(store.tree(), before)
  })

  test("reports each object created, changed or deleted after the seed", async () => {
    const { scenario, since } = await listening("session-lifecycle")
    scenario.release()
    assert.deepEqual(since(), [
      ["created WorkshopSession/solo-io-w05-7ctf"],
      ["changed WorkshopSession/solo-io-w05-7ctf"],
      ["changed WorkshopSession/solo-io-w05-7ctf"],
      ["created WorkshopAllocation/solo-io-w05-7ctf"],
      ["changed WorkshopAllocation/solo-io-w05-7ctf"],
      ["changed WorkshopSession/solo-io-w05-7ctf"],
      ["changed WorkshopAllocation/solo-io-w05-7ctf"],
      ["changed WorkshopAllocation/solo-io-w05-7ctf"],
      ["deleted WorkshopSession/solo-io-w05-7ctf"],
      ["deleted WorkshopAllocation/solo-io-w05-7ctf"],
    ])
  })

  test("a replayed ADDED event for an object that changed since the list reports the change", async () => {
    const { scenario, since } = await listening("healthy-install")
    const replayed = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")
    assert.ok(replayed)
    const object = replayed.value.object
    scenario.print("watch.workshopenvironments", {
      ...replayed.value,
      object: { ...object, metadata: { ...object.metadata, resourceVersion: "1" } },
    })
    assert.deepEqual(since(), [["changed WorkshopEnvironment/solo-io-w01"]])
  })
})

describe("the store's tree", () => {
  test("holds the portals, each with its environments, from the first lists", async () => {
    const { store } = await watching("healthy-install")
    const portals = store.tree().portals
    assert.deepEqual(
      portals.map((portal) => [portal.id, portal.name, portal.phase]),
      [["TrainingPortal/solo-io", "solo-io", "Running"]],
    )
    assert.deepEqual(
      portals[0]?.environments.map((environment) => [
        environment.id,
        environment.workshop,
        environment.capacity,
      ]),
      [
        ["WorkshopEnvironment/solo-io-w01", "lab-a01-llm-consumption", 5],
        ["WorkshopEnvironment/solo-io-w02", "lab-a04-llm-guardrails", 5],
        ["WorkshopEnvironment/solo-io-w03", "lab-b01-federate-mcp", 5],
        ["WorkshopEnvironment/solo-io-w04", "lab-b03-mcp-oauth", 5],
        ["WorkshopEnvironment/solo-io-w05", "lab-a01-kagent-getting-started", 2],
        ["WorkshopEnvironment/solo-io-w06", "lab-a02-operations-agent", 2],
        ["WorkshopEnvironment/solo-io-w07", "lab-a03-agent-skills", 2],
        ["WorkshopEnvironment/solo-io-w08", "lab-b01-kmcp-servers", 2],
        ["WorkshopEnvironment/solo-io-w09", "lab-b02-agent-mcp-tools", 2],
        ["WorkshopEnvironment/solo-io-w10", "lab-c01-agents-over-a2a", 2],
        ["WorkshopEnvironment/solo-io-w11", "lab-c02-delegate-from-a-coding-agent", 2],
      ],
    )
    assert.ok(portals[0]?.environments.every((environment) => environment.sessions.length === 0))
  })

  test("puts an environment under the portal its ownerReference names, or else its label", async () => {
    const { scenario, store } = await watching("throwaway-environments")
    scenario.release()
    const portal = scenario.documents.find((document) => document.watch === "watch.trainingportals")?.value
    const owned = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")?.value
    const orphan = scenario.documents.find(
      (document) => document.value.object.metadata.name === "educates-tui-fixture-orphan",
    )?.value
    assert.ok(portal && owned && orphan)
    const environmentsOf = () =>
      store.tree().portals.map((node) => [node.name, node.environments.map((environment) => environment.name)])

    // The recorded environments without a portal are in no portal's list.
    assert.deepEqual(environmentsOf(), [
      ["solo-io", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `solo-io-w${String(n).padStart(2, "0")}`)],
    ])

    // A second portal, an environment it owns that a label gives to solo-io, and an environment
    // that only a label gives to it.
    const acme = { ...portal.object, metadata: { ...portal.object.metadata, name: "acme" } }
    scenario.print("watch.trainingportals", { type: "ADDED", object: acme })
    const ownerReferences = [{ apiVersion: "training.educates.dev/v1beta1", kind: "TrainingPortal", name: "acme" }]
    scenario.print("watch.workshopenvironments", {
      type: "ADDED",
      object: {
        ...owned.object,
        metadata: {
          ...owned.object.metadata,
          name: "acme-w01",
          ownerReferences,
          labels: { "training.educates.dev/portal.name": "solo-io" },
        },
      },
    })
    scenario.print("watch.workshopenvironments", {
      type: "ADDED",
      object: {
        ...orphan.object,
        metadata: { ...orphan.object.metadata, labels: { "training.educates.dev/portal.name": "acme" } },
      },
    })
    assert.deepEqual(environmentsOf()[0], ["acme", ["acme-w01", "educates-tui-fixture-orphan"]])
    assert.equal(environmentsOf()[1]?.[1]?.length, 11)
  })

  test("groups the environments no portal holds, with their sessions, and has none in the group while there are none", async () => {
    const { scenario, store } = await watching("throwaway-environments")
    const withoutPortal = () =>
      store.tree().environmentsWithoutPortal.map((node) => [node.id, node.phase, node.workshop, node.sessions.length])
    assert.deepEqual(withoutPortal(), [])

    scenario.releaseThrough((document) => document.value.object.metadata.name === "educates-tui-fixture-orphan")
    assert.deepEqual(withoutPortal(), [
      ["WorkshopEnvironment/educates-tui-fixture-orphan", undefined, "lab-a01-llm-consumption", 0],
    ])

    scenario.release()
    assert.deepEqual(withoutPortal(), [
      ["WorkshopEnvironment/educates-tui-fixture-failing", "Pending", "educates-tui-missing-workshop", 0],
      ["WorkshopEnvironment/educates-tui-fixture-orphan", "Running", "lab-a01-llm-consumption", 0],
    ])

    // No recording has a session of an environment without a portal: this one is made from a portal's.
    const { value } = recordedFrom("session-lifecycle", "watch.workshopsessions")
    scenario.print("watch.workshopsessions", {
      type: "ADDED",
      object: {
        ...value.object,
        metadata: {
          ...value.object.metadata,
          name: "educates-tui-fixture-orphan-a1b2",
          labels: { "training.educates.dev/environment.name": "educates-tui-fixture-orphan" },
        },
      },
    })
    assert.deepEqual(
      store.tree().environmentsWithoutPortal[1]?.sessions.map((node) => node.id),
      ["WorkshopSession/educates-tui-fixture-orphan-a1b2"],
    )
    assert.equal(store.tree().portals[0]?.environments.length, 11)
  })

  test("has none in the group once its environments are deleted", async () => {
    const { scenario, store } = await watching("failing-environment")
    const withoutPortal = () => store.tree().environmentsWithoutPortal.map((node) => node.name)
    assert.deepEqual(withoutPortal(), ["educates-tui-fixture-failing", "educates-tui-fixture-orphan"])

    scenario.releaseThrough((document) => document.value.type === "DELETED")
    assert.deepEqual(withoutPortal(), ["educates-tui-fixture-failing"])
    scenario.release()
    assert.deepEqual(withoutPortal(), [])
  })

  test("groups an environment that names a portal the store doesn't hold, once the portals are listed", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const portals = runner.on(scenario.line(["get", "trainingportals.training.educates.dev", "-o", "json"])).cue()
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()
    const withoutPortal = () => store.tree().environmentsWithoutPortal.map((node) => node.name)
    assert.deepEqual(withoutPortal(), [], "an environment's portal may not be listed yet")

    const listed = new URL("../../test/fixtures/healthy-install/list-before.trainingportals.out", import.meta.url)
    portals.print(readFileSync(listed, "utf8"))
    portals.end()
    await flush()
    assert.deepEqual(withoutPortal(), [])

    const { value } = recordedFrom("healthy-install", "watch.workshopenvironments")
    scenario.print("watch.workshopenvironments", {
      type: "ADDED",
      object: {
        ...value.object,
        metadata: {
          ...value.object.metadata,
          name: "gone-w01",
          resourceVersion: "1",
          labels: { "training.educates.dev/portal.name": "gone" },
          ownerReferences: [],
        },
      },
    })
    assert.deepEqual(withoutPortal(), ["gone-w01"])

    // A portal's environments outlive it until the garbage collector deletes them.
    const portal = recordedFrom("healthy-install", "watch.trainingportals").value
    scenario.print("watch.trainingportals", { type: "DELETED", object: portal.object })
    assert.equal(withoutPortal().length, 12)
    assert.deepEqual(store.tree().portals, [])
  })

  test("sorts portals, environments and sessions by name, whatever order they come in", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const environment = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")
    const session = scenario.documents.find((document) => document.watch === "watch.workshopsessions")
    assert.ok(environment && session)
    const renamed = (document: typeof session, name: string) => ({
      type: "ADDED",
      object: { ...document.value.object, metadata: { ...document.value.object.metadata, name } },
    })
    scenario.print("watch.workshopenvironments", renamed(environment, "solo-io-w00"))
    scenario.print("watch.workshopsessions", renamed(session, "solo-io-w05-zz01"))
    scenario.print("watch.workshopsessions", renamed(session, "solo-io-w05-aa01"))

    const environments = store.tree().portals[0]?.environments ?? []
    assert.deepEqual(
      environments.slice(0, 2).map((node) => node.name),
      ["solo-io-w00", "solo-io-w01"],
    )
    assert.deepEqual(
      environments.find((node) => node.name === "solo-io-w05")?.sessions.map((node) => node.name),
      ["solo-io-w05-aa01", "solo-io-w05-zz01"],
    )
  })

  test("counts each environment's allocated, available and starting sessions", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const counts = () => {
      const node = store.tree().portals[0]?.environments.find((environment) => environment.name === "solo-io-w05")
      return node && [node.allocated, node.available, node.starting, node.capacity]
    }
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    assert.deepEqual(counts(), [0, 0, 0, 2])

    scenario.releaseThrough((document) => document === sessions[0])
    assert.deepEqual(counts(), [0, 0, 1, 2], "a session with no phase yet is starting")
    scenario.releaseThrough((document) => document === sessions[1])
    assert.deepEqual(counts(), [0, 0, 1, 2], "an Allocating session is starting")
    scenario.releaseThrough((document) => document === sessions[2])
    assert.deepEqual(counts(), [1, 0, 0, 2])

    // No recording has an Available or a Pending session: these are made from the recorded one.
    const allocated = sessions[2]?.value
    assert.ok(allocated)
    for (const [name, phase] of [
      ["solo-io-w05-avl1", "Available"],
      ["solo-io-w05-pnd1", "Pending"],
    ]) {
      scenario.print("watch.workshopsessions", {
        type: "ADDED",
        object: {
          ...allocated.object,
          metadata: { ...allocated.object.metadata, name },
          status: { educates: { phase } },
        },
      })
    }
    assert.deepEqual(counts(), [1, 1, 1, 2])

    scenario.release()
    assert.deepEqual(counts(), [0, 1, 1, 2])
  })

  test("gives each node the phase group of its phase", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const environment = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")
    const session = scenario.documents.find((document) => document.watch === "watch.workshopsessions")
    assert.ok(environment && session)
    const phases: [string, string | undefined][] = [
      ["no-phase", undefined],
      ["pending", "Pending"],
      ["allocating", "Allocating"],
      ["allocated", "Allocated"],
      ["available", "Available"],
      ["stopping", "Stopping"],
      ["failed", "Failed"],
      ["running", "Running"],
      ["unknown", "Unknown"],
    ]
    for (const [name, phase] of phases) {
      scenario.print("watch.workshopsessions", {
        type: "ADDED",
        object: {
          ...session.value.object,
          metadata: { ...session.value.object.metadata, name: `solo-io-w05-${name}` },
          status: phase === undefined ? {} : { educates: { phase } },
        },
      })
    }
    scenario.print("watch.workshopenvironments", {
      type: "MODIFIED",
      object: {
        ...environment.value.object,
        metadata: { ...environment.value.object.metadata, resourceVersion: "1" },
        status: { educates: { phase: "Retrying" } },
      },
    })

    const portal = store.tree().portals[0]
    assert.equal(portal?.group, "ready")
    const environments = portal?.environments ?? []
    assert.deepEqual(
      environments.slice(0, 2).map((node) => [node.name, node.group]),
      [
        ["solo-io-w01", "progressing"],
        ["solo-io-w02", "ready"],
      ],
    )
    assert.deepEqual(
      environments.find((node) => node.name === "solo-io-w05")?.sessions.map((node) => [node.name, node.group]),
      [
        ["solo-io-w05-allocated", "ready"],
        ["solo-io-w05-allocating", "progressing"],
        ["solo-io-w05-available", "idle"],
        ["solo-io-w05-failed", "failed"],
        ["solo-io-w05-no-phase", "unknown"],
        ["solo-io-w05-pending", "progressing"],
        ["solo-io-w05-running", "ready"],
        ["solo-io-w05-stopping", "stopping"],
        ["solo-io-w05-unknown", "unknown"],
      ],
    )
  })

  test("holds every workshop, sorted by name, with its title, as the watch changes them", async () => {
    const { scenario, store } = await watching("healthy-install")
    const workshops = () => store.tree().workshops.map((workshop) => [workshop.id, workshop.title])
    assert.deepEqual(workshops(), [
      ["Workshop/lab-a01-kagent-getting-started", "Getting Started with kagent"],
      ["Workshop/lab-a01-llm-consumption", "Program agentgateway for LLM Consumption"],
      ["Workshop/lab-a02-operations-agent", "Operate the Cluster with an Agent"],
      ["Workshop/lab-a03-agent-skills", "Build AI Agents with Agent Skills"],
      ["Workshop/lab-a04-llm-guardrails", "Apply LLM Guardrails with agentgateway"],
      ["Workshop/lab-b01-federate-mcp", "Federate MCP Servers with agentgateway"],
      ["Workshop/lab-b01-kmcp-servers", "Build, Run and Deploy MCP Servers with kmcp"],
      ["Workshop/lab-b02-agent-mcp-tools", "Give Agents Custom MCP Tools"],
      ["Workshop/lab-b03-mcp-oauth", "Secure Your MCP Servers with OAuth"],
      ["Workshop/lab-c01-agents-over-a2a", "Talk to Agents over A2A"],
      ["Workshop/lab-c02-delegate-from-a-coding-agent", "Delegate to kagent from Your Coding Agent"],
    ])

    const recorded = scenario.documents.find((document) => document.watch === "watch.workshops")?.value
    assert.ok(recorded)
    scenario.print("watch.workshops", {
      type: "ADDED",
      object: { ...recorded.object, metadata: { ...recorded.object.metadata, name: "intro" }, spec: {} },
    })
    scenario.print("watch.workshops", { type: "DELETED", object: recorded.object })
    assert.deepEqual(workshops().slice(0, 2), [
      ["Workshop/intro", undefined],
      ["Workshop/lab-a01-llm-consumption", "Program agentgateway for LLM Consumption"],
    ])
    assert.equal(workshops().length, 11)
  })

  test("follows the watches: a session joins the environment its label names, then goes", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const sessionsOf = (name: string) =>
      store
        .tree()
        .portals[0]?.environments.find((environment) => environment.name === name)
        ?.sessions.map((session) => [session.id, session.phase])

    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    assert.deepEqual(sessionsOf("solo-io-w05"), [["WorkshopSession/solo-io-w05-7ctf", undefined]])

    scenario.releaseThrough((document) => document.value.object.status?.educates?.phase === "Allocated")
    assert.deepEqual(sessionsOf("solo-io-w05"), [["WorkshopSession/solo-io-w05-7ctf", "Allocated"]])

    scenario.release()
    assert.deepEqual(sessionsOf("solo-io-w05"), [])
    assert.deepEqual(
      store.tree().portals[0]?.environments.map((environment) => environment.sessions.length),
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    )
  })
})

describe("the store's details", () => {
  test("give a portal's phase, message, URL, namespace, admin Secret, access code, workshops, environments and sessions", async () => {
    const { store } = await watching("healthy-install")
    assert.deepEqual(store.details("TrainingPortal/solo-io"), {
      kind: "TrainingPortal",
      name: "solo-io",
      phase: "Running",
      group: "ready",
      message: undefined,
      url: "https://solo-io-ui.default.educates.test",
      namespace: "solo-io-ui",
      adminSecret: "training-portal-admin-credentials",
      accessCode: false,
      workshops: [
        "lab-a01-llm-consumption",
        "lab-a04-llm-guardrails",
        "lab-b01-federate-mcp",
        "lab-b03-mcp-oauth",
        "lab-a01-kagent-getting-started",
        "lab-a02-operations-agent",
        "lab-a03-agent-skills",
        "lab-b01-kmcp-servers",
        "lab-b02-agent-mcp-tools",
        "lab-c01-agents-over-a2a",
        "lab-c02-delegate-from-a-coding-agent",
      ],
      environments: 11,
      sessions: [],
    })
  })

  test("give an environment's phase, message, workshop, portal, namespace, capacity, reserved and sessions", async () => {
    const { scenario, store } = await watching("throwaway-environments")
    assert.deepEqual(store.details("WorkshopEnvironment/solo-io-w05"), {
      kind: "WorkshopEnvironment",
      name: "solo-io-w05",
      phase: "Running",
      group: "ready",
      message: undefined,
      workshop: "lab-a01-kagent-getting-started",
      portal: "solo-io",
      namespace: "solo-io-w05",
      capacity: 2,
      reserved: 0,
      sessions: [],
    })

    scenario.release()
    assert.deepEqual(store.details("WorkshopEnvironment/educates-tui-fixture-failing"), {
      kind: "WorkshopEnvironment",
      name: "educates-tui-fixture-failing",
      phase: "Pending",
      group: "progressing",
      message: "Workshop educates-tui-missing-workshop is not available.",
      workshop: "educates-tui-missing-workshop",
      portal: undefined,
      namespace: "educates-tui-fixture-failing",
      capacity: undefined,
      reserved: undefined,
      sessions: [],
    })
  })

  test("give a session's phase, message, URL, environment, portal, workshop, namespace, start and allocation", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const session = "WorkshopSession/solo-io-w05-7ctf"
    const recorded = {
      kind: "WorkshopSession",
      name: "solo-io-w05-7ctf",
      environment: "solo-io-w05",
      portal: "solo-io",
      workshop: "lab-a01-kagent-getting-started",
      namespace: "solo-io-w05-7ctf",
      created: "2026-12-19T16:56:25Z",
    }
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    assert.deepEqual(store.details(session), {
      ...recorded,
      phase: undefined,
      group: "unknown",
      message: undefined,
      url: undefined,
      allocation: undefined,
    })

    const allocations = scenario.documents.filter((document) => document.watch === "watch.workshopallocations")
    // The session turns Allocated, still without its URL, before its allocation appears.
    scenario.releaseThrough((document) => document === allocations[0])
    assert.deepEqual(store.details(session), {
      ...recorded,
      phase: "Allocated",
      group: "ready",
      message: undefined,
      url: undefined,
      allocation: { phase: undefined, group: "unknown", message: undefined, user: "solo-io_chpfjccstdud4d7xf376mlfzde" },
    })

    scenario.releaseThrough((document) => document === allocations[3])
    assert.deepEqual(store.details(session), {
      ...recorded,
      phase: "Allocated",
      group: "ready",
      message: undefined,
      url: "https://solo-io-w05-7ctf.default.educates.test",
      allocation: { phase: "Allocated", group: "ready", message: undefined, user: "solo-io_chpfjccstdud4d7xf376mlfzde" },
    })

    scenario.release()
    assert.equal(store.details(session), null)
  })

  test("name a session's namespace after its environment and its spec's session id", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const recorded = scenario.documents.find((document) => document.watch === "watch.workshopsessions")?.value
    assert.ok(recorded)
    const spec = recorded.object.spec ?? {}
    scenario.print("watch.workshopsessions", {
      type: "ADDED",
      object: {
        ...recorded.object,
        metadata: { ...recorded.object.metadata, name: "solo-io-w05-other" },
        spec: { ...spec, session: { ...(spec.session as object), id: "x9z2" } },
      },
    })
    const details = store.details("WorkshopSession/solo-io-w05-other")
    assert.equal(details?.kind === "WorkshopSession" && details.namespace, "solo-io-w05-x9z2")
  })

  test("count an environment's sessions, and its portal's, by phase", async () => {
    const { scenario, store } = await watching("session-lifecycle")
    const recorded = scenario.documents.find((document) => document.watch === "watch.workshopsessions")?.value
    assert.ok(recorded)
    const sessions: [string, string, string | undefined][] = [
      ["solo-io-w05", "a", "Running"],
      ["solo-io-w05", "b", "Allocated"],
      ["solo-io-w05", "c", undefined],
      ["solo-io-w05", "d", "Allocated"],
      ["solo-io-w05", "e", "Available"],
      ["solo-io-w05", "f", "Unknown"],
      ["solo-io-w03", "a", "Available"],
      ["solo-io-w03", "b", "Stopping"],
      ["solo-io-w03", "c", "Failed"],
      ["solo-io-w03", "d", "Pending"],
      ["solo-io-w03", "e", "Allocating"],
    ]
    for (const [environment, id, phase] of sessions) {
      const labels = { "training.educates.dev/environment.name": environment }
      scenario.print("watch.workshopsessions", {
        type: "ADDED",
        object: {
          ...recorded.object,
          metadata: { ...recorded.object.metadata, name: `${environment}-${id}`, labels },
          status: phase === undefined ? {} : { educates: { phase } },
        },
      })
    }
    const sessionsOf = (id: string) => {
      const details = store.details(id)
      return details?.kind === "TrainingPortal" || details?.kind === "WorkshopEnvironment" ? details.sessions : null
    }
    assert.deepEqual(sessionsOf("WorkshopEnvironment/solo-io-w05"), [
      { phase: "Available", count: 1 },
      { phase: "Allocated", count: 2 },
      { phase: "Running", count: 1 },
      { phase: "Unknown", count: 1 },
      { phase: undefined, count: 1 },
    ])
    assert.deepEqual(sessionsOf("WorkshopEnvironment/solo-io-w03"), [
      { phase: "Available", count: 1 },
      { phase: "Allocating", count: 1 },
      { phase: "Stopping", count: 1 },
      { phase: "Pending", count: 1 },
      { phase: "Failed", count: 1 },
    ])
    assert.deepEqual(sessionsOf("WorkshopEnvironment/solo-io-w01"), [])
    assert.deepEqual(sessionsOf("TrainingPortal/solo-io"), [
      { phase: "Available", count: 2 },
      { phase: "Allocating", count: 1 },
      { phase: "Allocated", count: 2 },
      { phase: "Stopping", count: 1 },
      { phase: "Pending", count: 1 },
      { phase: "Failed", count: 1 },
      { phase: "Running", count: 1 },
      { phase: "Unknown", count: 1 },
      { phase: undefined, count: 1 },
    ])
  })

  test("give a workshop's title, difficulty, duration, URL, the portals listing it and the environments running it", async () => {
    const { scenario, store } = await watching("throwaway-environments")
    assert.deepEqual(store.details("Workshop/lab-a01-llm-consumption"), {
      kind: "Workshop",
      name: "lab-a01-llm-consumption",
      title: "Program agentgateway for LLM Consumption",
      difficulty: "beginner",
      duration: "30m",
      url: undefined,
      portals: ["solo-io"],
      environments: ["solo-io-w01"],
    })

    // The orphan environment runs it too; a second portal lists it, and no recorded workshop has a URL.
    scenario.release()
    const portal = scenario.documents.find((document) => document.watch === "watch.trainingportals")?.value
    const workshop = scenario.documents.find(
      (document) => document.value.object.metadata.name === "lab-a01-llm-consumption",
    )?.value
    assert.ok(portal && workshop)
    scenario.print("watch.trainingportals", {
      type: "ADDED",
      object: {
        ...portal.object,
        metadata: { ...portal.object.metadata, name: "acme" },
        spec: {
          ...portal.object.spec,
          workshops: [{ name: "lab-b01-federate-mcp" }, { name: "lab-a01-llm-consumption" }],
        },
      },
    })
    const url = "https://github.com/educates/lab-a01-llm-consumption"
    scenario.print("watch.workshops", {
      type: "MODIFIED",
      object: {
        ...workshop.object,
        metadata: { ...workshop.object.metadata, resourceVersion: "1" },
        spec: { ...workshop.object.spec, url },
      },
    })
    assert.deepEqual(store.details("Workshop/lab-a01-llm-consumption"), {
      kind: "Workshop",
      name: "lab-a01-llm-consumption",
      title: "Program agentgateway for LLM Consumption",
      difficulty: "beginner",
      duration: "30m",
      url,
      portals: ["acme", "solo-io"],
      environments: ["educates-tui-fixture-orphan", "solo-io-w01"],
    })
  })

  test("give a workshop no portal lists and no environment runs, with neither", async () => {
    const { scenario, store } = await watching("healthy-install")
    const recorded = scenario.documents.find((document) => document.watch === "watch.workshops")?.value
    assert.ok(recorded)
    scenario.print("watch.workshops", {
      type: "ADDED",
      object: { ...recorded.object, metadata: { ...recorded.object.metadata, name: "intro" }, spec: {} },
    })
    assert.deepEqual(store.details("Workshop/intro"), {
      kind: "Workshop",
      name: "intro",
      title: undefined,
      difficulty: undefined,
      duration: undefined,
      url: undefined,
      portals: [],
      environments: [],
    })
  })

  test("are null for a node the store doesn't hold", async () => {
    const { store } = await watching("healthy-install")
    assert.equal(store.details("TrainingPortal/acme"), null)
    assert.equal(store.details("Portals"), null)
  })
})

describe("the store's health", () => {
  test("gives the four installer resources' phases, Ready groups, conditions and installed versions", async () => {
    const { store } = await watching("healthy-install")
    const { resources } = store.health()
    assert.deepEqual(
      resources.map((resource) => [
        resource.kind,
        resource.object?.metadata?.name,
        resource.phase,
        resource.group,
        resource.installedVersion,
      ]),
      [
        ["EducatesClusterConfig", "cluster", "Ready", "ready", undefined],
        ["SecretsManager", "cluster", "Ready", "ready", "4.0.0-alpha.16"],
        ["SessionManager", "cluster", "Ready", "ready", "4.0.0-alpha.16"],
        ["LookupService", "cluster", "Ready", "ready", "4.0.0-alpha.16"],
      ],
    )
    assert.deepEqual(resources[3]?.conditions, [
      {
        type: "ClusterConfigAvailable",
        status: "True",
        group: "ready",
        reason: "ClusterConfigReady",
        message: "EducatesClusterConfig 'cluster' is Ready",
        lastTransitionTime: "2026-12-14T16:25:50Z",
      },
      {
        type: "Deployed",
        status: "True",
        group: "ready",
        reason: "ChartInstalled",
        message: "lookup-service chart 4.0.0-alpha.16 installed in namespace educates",
        lastTransitionTime: "2026-12-14T16:25:51Z",
      },
      {
        type: "Ready",
        status: "True",
        group: "ready",
        reason: "LookupServiceReady",
        message: "lookup-service is installed and rolled out",
        lastTransitionTime: "2026-12-16T09:48:18Z",
      },
    ])
    assert.deepEqual(
      resources.map((resource) => resource.conditions.length),
      [6, 3, 8, 3],
    )
  })

  test("gives EducatesClusterConfig's mode, its service conditions and its bundled chart versions", async () => {
    const { store } = await watching("healthy-install")
    const health = store.health()
    assert.equal(health.mode, "Managed")
    assert.deepEqual(
      health.services.map((service) => [service.type, service.status, service.group, service.reason]),
      [
        ["CertificatesReady", "True", "ready", "CertificateIssued"],
        ["IngressReady", "True", "ready", "BundledContourReady"],
        // The cluster manages no DNS, so it reports no DNSReady.
        ["DNSReady", undefined, "unknown", undefined],
        ["PolicyEnforcementReady", "True", "ready", "BundledKyvernoReady"],
      ],
    )
    assert.deepEqual(health.charts, [
      { chart: "cert-manager", version: "v1.21.3" },
      { chart: "contour", version: "0.9.0" },
      { chart: "kyverno", version: "3.9.2" },
    ])
  })

  test("give an installer resource the cluster doesn't hold no object, phase, conditions or version", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const lookups = "lookupservices.platform.educates.dev"
    runner.on(scenario.line(["get", lookups, "-o", "json"])).returns('{"apiVersion": "v1", "items": [], "kind": "List"}\n')
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()
    assert.deepEqual(store.health().resources[3], {
      kind: "LookupService",
      object: undefined,
      phase: undefined,
      group: "unknown",
      conditions: [],
      installedVersion: undefined,
    })
    assert.equal(store.health().resources[2]?.phase, "Ready")
  })

  test("let an installer resource go when its watch deletes it", async () => {
    const { scenario, store } = await watching("healthy-install")
    const secrets = scenario.documents.find((document) => document.watch === "watch.secretsmanagers")
    assert.ok(secrets)
    scenario.print("watch.secretsmanagers", { ...secrets.value, type: "DELETED" })
    assert.equal(store.health().resources[1]?.object, undefined)
    assert.equal(store.health().resources[1]?.group, "unknown")
  })

  test("follow an installer condition that flips, with its reason, message and transition time", async () => {
    const runner = createFakeRunner()
    playScenario(runner, "healthy-install")
    // The flip's recording has only the installer resources: the others come from the healthy one.
    const flip = playScenario(runner, "installer-condition-flip")
    const store = createStore()
    startSources({ runner, context: flip.context, store })
    await flush()
    const lookup = () => store.health().resources[3]
    const ready = () => lookup()?.conditions.find((condition) => condition.type === "Ready")
    const flips = flip.documents.filter((document) => document.watch === "watch.lookupservices")
    assert.equal(flips.length, 3)

    flip.releaseThrough((document) => document === flips[1])
    assert.equal(lookup()?.phase, "Installing")
    assert.equal(lookup()?.group, "failed")
    assert.deepEqual(ready(), {
      type: "Ready",
      status: "False",
      group: "failed",
      reason: "WaitingForDeployment",
      message: "lookup-service Deployment has not rolled out yet",
      lastTransitionTime: "2026-12-19T16:41:41Z",
    })
    assert.equal(store.health().resources[2]?.group, "ready", "the others stay ready")

    flip.releaseThrough((document) => document === flips[2])
    assert.equal(lookup()?.phase, "Ready")
    assert.equal(lookup()?.group, "ready")
    assert.equal(ready()?.lastTransitionTime, "2026-12-19T16:41:47Z")
  })
})
