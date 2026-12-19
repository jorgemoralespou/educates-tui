import assert from "node:assert/strict"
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
    return { scenario, store, notified }
  }

  test("each kind's first list seeds the store and notifies, reporting nothing", async () => {
    const { store, notified } = await listening("healthy-install")
    assert.deepEqual(notified, [[], [], [], []])
    assert.equal(store.tree().portals[0]?.environments.length, 11)
  })

  test("a replayed ADDED event for an object held unchanged changes nothing", async () => {
    const { scenario, store, notified } = await listening("healthy-install")
    const before = store.tree()
    scenario.release()
    assert.deepEqual(notified, [[], [], [], []])
    assert.deepEqual(store.tree(), before)
  })

  test("reports each object created, changed or deleted after the seed", async () => {
    const { scenario, notified } = await listening("session-lifecycle")
    scenario.release()
    assert.deepEqual(notified.slice(4), [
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
    const { scenario, notified } = await listening("healthy-install")
    const replayed = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")
    assert.ok(replayed)
    const object = replayed.value.object
    scenario.print("watch.workshopenvironments", {
      ...replayed.value,
      object: { ...object, metadata: { ...object.metadata, resourceVersion: "1" } },
    })
    assert.deepEqual(notified.slice(4), [["changed WorkshopEnvironment/solo-io-w01"]])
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
