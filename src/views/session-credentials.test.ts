import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { load } from "js-yaml"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type Scenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>
type RecordedObject = WatchDocument["object"]

/** A screen wide and tall enough for an object's whole YAML, its annotations unwrapped. */
const WHOLE = { columns: 4400, rows: 200 }

// Fake credentials of the hand-made environment and session.
const ENVIRONMENT_PASSWORD = "fake-environment-session-password" // betterleaks:allow
const REQUEST_TOKEN = "fake-workshop-request-token" // betterleaks:allow
const SESSION_PASSWORD = "fake-session-dashboard-password" // betterleaks:allow
const CONFIG_PASSWORD = "fake-session-config-password" // betterleaks:allow
const MASK = "••••••••"

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string, size = WHOLE) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore(scenario.context)
  let app: TestApp | undefined
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    platform: "darwin",
    quit: () => {},
    // runApp paints a redraw on the next turn, before the next key; the test app paints on a read.
    redraw: () => {
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, store }
}

/** Presses each key in turn. */
function press(app: TestApp, ...keys: string[]) {
  for (const key of keys) {
    app.press(key)
  }
}

/** The column of the details pane's left border: the second box on the explorer's top row. */
function detailsColumn(app: TestApp) {
  const top = app.screen()[1] ?? ""
  const corner = top.indexOf("╭", 1)
  assert.ok(corner > 0, "the explorer's top row has two boxes")
  return corner
}

/**
 * The rows the open tab shows below the tab row, with their indentation, inside the pane's
 * border and padding and short of the scroll bar's column.
 */
function tabRows(app: TestApp) {
  const left = detailsColumn(app)
  const screen = app.screen()
  const bottom = screen.findIndex((line, y) => y > 1 && line[left] === "╰")
  // The right border, the padding and the scroll bar's column.
  const right = (screen[1] ?? "").length - 3
  return screen.slice(4, bottom).map((line) => line.slice(left + 2, right).trimEnd())
}

/** The open tab's object, read back from its YAML. */
function shownObject(app: TestApp) {
  return load(tabRows(app).join("\n"))
}

/** The object named `name` in a scenario's recorded list of `resource`, before the watches started. */
function listed(scenario: string, resource: string, name: string): RecordedObject {
  const file = new URL(`../../test/fixtures/${scenario}/list-before.${resource}.out`, import.meta.url)
  const list = JSON.parse(readFileSync(file, "utf8")) as { items: RecordedObject[] }
  const object = list.items.find((item) => item.metadata.name === name)
  assert.ok(object, `${scenario} lists ${resource} ${name}`)
  return object
}

/** `object` with `spec` merged into its spec, in it and in its kopf annotation, which repeats its spec. */
function withSpec(object: RecordedObject, spec: Record<string, unknown>): RecordedObject {
  const merged = { ...object.spec, ...spec }
  return {
    ...object,
    metadata: {
      ...object.metadata,
      annotations: { "kopf.zalando.org/last-handled-configuration": `${JSON.stringify({ spec: merged })}\n` },
      resourceVersion: "1",
    },
    spec: merged,
  }
}

/** The recorded environment solo-io-w01 with `password` for its sessions and `token` for its requests. */
function environmentWith(password: string, token: string): RecordedObject {
  const recorded = listed("healthy-install", "workshopenvironments", "solo-io-w01")
  const session = recorded.spec?.session as Record<string, unknown>
  return withSpec(recorded, { session: { ...session, password }, request: { enabled: true, token } })
}

/** The first recorded document of session-lifecycle's session. */
function recordedSession(scenario: Scenario): RecordedObject {
  const added = scenario.documents.find((document) => document.watch === "watch.workshopsessions")
  assert.ok(added)
  return added.value.object
}

/** The recorded session with `password` for its dashboard and `config` for its config. */
function sessionWith(scenario: Scenario, password: string, config: string): RecordedObject {
  const recorded = recordedSession(scenario)
  const session = recorded.spec?.session as Record<string, unknown>
  const configured = { ...(session.config as Record<string, unknown>), password: config }
  return withSpec(recorded, { session: { ...session, password, config: configured } })
}

/** A recorded object as the YAML tab shows it: without its managed fields. */
function withoutManagedFields(object: RecordedObject) {
  const { managedFields: _managedFields, ...metadata } = object.metadata
  return { ...object, metadata }
}

/** The keys that select session-lifecycle's session in the tree, its environment expanded. */
const TO_SESSION = ["down", "down", "down", "down", "down", "down", "enter", "down"]

describe("an environment's session password and request token", () => {
  test("show masked in its YAML, in the spec and the annotation, and nowhere on the screen", async () => {
    const { app, scenario } = await open("healthy-install")
    scenario.print("watch.workshopenvironments", {
      type: "MODIFIED",
      object: environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN),
    })
    press(app, "down", "down", "4")
    const screen = app.screen().join("\n")
    for (const secret of [ENVIRONMENT_PASSWORD, REQUEST_TOKEN]) {
      assert.ok(!screen.includes(secret), `the screen shows ${secret}`)
    }
    assert.deepEqual(shownObject(app), environmentWith(MASK, MASK))
  })

  test("never reach the store", async () => {
    const { scenario, store } = await open("healthy-install")
    scenario.print("watch.workshopenvironments", {
      type: "MODIFIED",
      object: environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN),
    })
    const id = "WorkshopEnvironment/solo-io-w01"
    assert.ok(store.object(id))
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    for (const secret of [ENVIRONMENT_PASSWORD, REQUEST_TOKEN]) {
      assert.ok(!held.includes(secret), `the store holds ${secret}`)
    }
  })
})

describe("a session's passwords", () => {
  test("show masked in its YAML, its dashboard's and its config's, and nowhere on the screen", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    scenario.print("watch.workshopsessions", {
      type: "MODIFIED",
      object: sessionWith(scenario, SESSION_PASSWORD, CONFIG_PASSWORD),
    })
    press(app, ...TO_SESSION, "4")
    const screen = app.screen().join("\n")
    for (const secret of [SESSION_PASSWORD, CONFIG_PASSWORD]) {
      assert.ok(!screen.includes(secret), `the screen shows ${secret}`)
    }
    assert.deepEqual(shownObject(app), withoutManagedFields(sessionWith(scenario, MASK, MASK)))
  })

  test("never reach the store", async () => {
    const { scenario, store } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    scenario.print("watch.workshopsessions", {
      type: "MODIFIED",
      object: sessionWith(scenario, SESSION_PASSWORD, CONFIG_PASSWORD),
    })
    const id = `WorkshopSession/${recordedSession(scenario).metadata.name}`
    assert.ok(store.object(id))
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    for (const secret of [SESSION_PASSWORD, CONFIG_PASSWORD]) {
      assert.ok(!held.includes(secret), `the store holds ${secret}`)
    }
  })
})
