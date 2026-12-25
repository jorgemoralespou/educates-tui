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

/**
 * The name of the env entry whose name holds API_KEY that the recording sets to a plain value, in
 * solo-io-w01's copy of its workshop.
 */
const RECORDED_API_KEY_NAME = "MOCK_LLM_API_KEY"

/**
 * `value` with the value of every env entry named MOCK_LLM_API_KEY masked, at any depth, as the
 * store masks the one in solo-io-w01's copy of its workshop.
 */
function withRecordedApiKeyMasked<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => withRecordedApiKeyMasked(item)) as T
  }
  if (value === null || typeof value !== "object") {
    return value
  }
  const record = value as Record<string, unknown>
  if (record.name === RECORDED_API_KEY_NAME && typeof record.value === "string") {
    return { ...record, value: MASK } as T
  }
  return Object.fromEntries(Object.entries(record).map(([key, held]) => [key, withRecordedApiKeyMasked(held)])) as T
}

/**
 * The recorded environment solo-io-w01 as the store holds it: its sessions' password and request
 * token masked, and the API key its workshop copy sets.
 */
function maskedEnvironment(): RecordedObject {
  return withRecordedApiKeyMasked(environmentWith(MASK, MASK))
}

/** The first recorded document of session-lifecycle's session. */
function recordedSession(scenario: Scenario): RecordedObject {
  const added = scenario.documents.find((document) => document.watch === "watch.workshopsessions")
  assert.ok(added)
  return added.value.object
}

/**
 * The recorded session with `password` for its dashboard and `config` for its config, and, when
 * given, `clientSecret` as the value of its env's PORTAL_CLIENT_SECRET, which the capture
 * recorded as REDACTED.
 */
function sessionWith(scenario: Scenario, password: string, config: string, clientSecret?: string): RecordedObject {
  const recorded = recordedSession(scenario)
  const session = recorded.spec?.session as Record<string, unknown>
  const configured = { ...(session.config as Record<string, unknown>), password: config }
  const env = (session.env as { name: string; value?: string }[]).map((entry) =>
    clientSecret !== undefined && entry.name === "PORTAL_CLIENT_SECRET" ? { ...entry, value: clientSecret } : entry,
  )
  return withSpec(recorded, { session: { ...session, password, config: configured, env } })
}

/** The recorded session as the store holds it: its passwords and its portal client's secret masked. */
function maskedSession(scenario: Scenario): RecordedObject {
  return sessionWith(scenario, MASK, MASK, MASK)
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
    assert.deepEqual(shownObject(app), maskedEnvironment())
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
    assert.deepEqual(shownObject(app), withoutManagedFields(maskedSession(scenario)))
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

/** The reads of one object by its name that the app ran, on any context, oldest first. */
function reads(runner: { started: readonly string[] }) {
  return runner.started.filter((line) => / get workshop(environment|session)s\.training\.educates\.dev [^-]/.test(line))
}

/** The command line that reads the recorded environment solo-io-w01 whole, as x reads it. */
function environmentRead(scenario: Scenario) {
  return scenario.line(["get", "workshopenvironments.training.educates.dev", "solo-io-w01", "-o", "json"])
}

/** The command line that reads session-lifecycle's session whole, as x reads it. */
function sessionRead(scenario: Scenario) {
  const name = recordedSession(scenario).metadata.name
  return scenario.line(["get", "workshopsessions.training.educates.dev", name, "-o", "json"])
}

/** Opens healthy-install with the hand-made environment selected, its YAML open with the focus in it. */
async function environmentYaml() {
  const opened = await open("healthy-install")
  opened.scenario.print("watch.workshopenvironments", {
    type: "MODIFIED",
    object: environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN),
  })
  press(opened.app, "down", "down", "4", "tab")
  return opened
}

describe("x in an environment's YAML", () => {
  test("shows its session password and request token, read at that moment, and x again masks them", async () => {
    const { app, runner, scenario } = await environmentYaml()
    runner.on(environmentRead(scenario)).returns(JSON.stringify(environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN)))
    app.press("x")
    await flush()
    const masked = maskedEnvironment()
    const revealed = { ...masked, spec: environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN).spec }
    assert.deepEqual(shownObject(app), revealed, "the spec shows both, the annotation still masks them")
    assert.deepEqual(reads(runner), [environmentRead(scenario)])
    app.press("x")
    assert.deepEqual(shownObject(app), masked)
    assert.deepEqual(reads(runner), [environmentRead(scenario)], "masking reads nothing")
  })
})

/** Opens session-lifecycle with the hand-made session selected, its YAML open with the focus in it. */
async function sessionYaml() {
  const opened = await open("session-lifecycle")
  const { app, scenario } = opened
  scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
  scenario.print("watch.workshopsessions", {
    type: "MODIFIED",
    object: sessionWith(scenario, SESSION_PASSWORD, CONFIG_PASSWORD),
  })
  press(app, ...TO_SESSION, "4", "tab")
  return opened
}

describe("x in a session's YAML", () => {
  test("shows its dashboard's password, read at that moment, never its config password, and x again masks it", async () => {
    const { app, runner, scenario } = await sessionYaml()
    runner.on(sessionRead(scenario)).returns(JSON.stringify(sessionWith(scenario, SESSION_PASSWORD, CONFIG_PASSWORD)))
    app.press("x")
    await flush()
    const masked = withoutManagedFields(maskedSession(scenario))
    const session = masked.spec?.session as Record<string, unknown>
    const revealed = { ...masked, spec: { ...masked.spec, session: { ...session, password: SESSION_PASSWORD } } }
    assert.deepEqual(shownObject(app), revealed)
    assert.ok(!app.screen().join("\n").includes(CONFIG_PASSWORD), "the screen shows the config password")
    assert.deepEqual(reads(runner), [sessionRead(scenario)])
    app.press("x")
    assert.deepEqual(shownObject(app), masked)
  })

  test("leaves the config password masked whatever is pressed", async () => {
    const { app, runner, scenario } = await sessionYaml()
    runner.on(sessionRead(scenario)).returns(JSON.stringify(sessionWith(scenario, SESSION_PASSWORD, CONFIG_PASSWORD)))
    runner.on("pbcopy").returns("")
    const shown: string[] = []
    for (const key of ["x", "x", "x", "w", "y", "1", "x", "y", "2", "x", "4", "x", "shift+tab", "x", "y"]) {
      app.press(key)
      await flush()
      shown.push(app.screen().join("\n"))
    }
    for (const screen of shown) {
      assert.ok(!screen.includes(CONFIG_PASSWORD), screen)
    }
    assert.ok(!runner.stdin.some((written) => written.text.includes(CONFIG_PASSWORD)), "a copy holds the config password")
  })
})

/** The help line, the screen's last row. */
function helpLine(app: TestApp) {
  return (app.screen().at(-1) ?? "").trim()
}

describe("x on a session or an environment it can't read", () => {
  test("says only that it couldn't read an environment's password and request token", async () => {
    const { app, runner, scenario } = await environmentYaml()
    runner.on(environmentRead(scenario)).fails(`error: it broke near "token": "${REQUEST_TOKEN}"\n`, 1)
    app.press("x")
    await flush()
    assert.equal(helpLine(app), "Couldn't read the password and request token of solo-io-w01.")
    assert.ok(!app.screen().join("\n").includes(REQUEST_TOKEN))
    assert.deepEqual(shownObject(app), maskedEnvironment())
  })

  test("says only that it couldn't read a session's password", async () => {
    const { app, runner, scenario } = await sessionYaml()
    runner.on(sessionRead(scenario)).returns(`password: ${SESSION_PASSWORD}\n`)
    app.press("x")
    await flush()
    assert.equal(helpLine(app), `Couldn't read the password of ${recordedSession(scenario).metadata.name}.`)
    assert.ok(!app.screen().join("\n").includes(SESSION_PASSWORD))
  })
})

describe("x on a session's or an environment's Status", () => {
  test("reads nothing and isn't named: their Status shows no credentials", async () => {
    const { app, runner } = await environmentYaml()
    app.resize(100, 30)
    assert.equal(
      helpLine(app),
      "↑↓ scroll · w wrap · ←→ tab · 1-4 tab · y copy · x reveal · c context · ? keys · q quit",
      "the YAML names x",
    )
    app.press("1")
    assert.ok(!helpLine(app).includes("x reveal"), helpLine(app))
    app.press("x")
    await flush()
    assert.deepEqual(reads(runner), [])
  })

  test("leaves a session's Status as it is, and names x only on its YAML, within 100 columns", async () => {
    const { app, runner } = await sessionYaml()
    app.resize(100, 30)
    assert.equal(
      helpLine(app),
      "↑↓ scroll · w wrap · ←→ tab · 1-4 tab · y copy · x reveal · c context · ? keys · q quit",
      "the YAML names x",
    )
    app.press("1")
    assert.ok(!helpLine(app).includes("x reveal"), helpLine(app))
    app.resize(140, 40)
    const status = app.screen().join("\n")
    assert.ok(!status.includes("Password") && !status.includes(MASK), "the Status shows no password")
    app.press("x")
    await flush()
    assert.deepEqual(reads(runner), [])
  })
})

describe("an environment's revealed credentials", () => {
  test("mask again when the selection leaves the environment, and coming back doesn't show them", async () => {
    const { app, runner, scenario } = await environmentYaml()
    runner.on(environmentRead(scenario)).returns(JSON.stringify(environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN)))
    app.press("x")
    await flush()
    assert.ok(app.screen().join("\n").includes(REQUEST_TOKEN))
    press(app, "shift+tab", "down", "up")
    assert.deepEqual(shownObject(app), maskedEnvironment())
    assert.ok(!app.screen().join("\n").includes(REQUEST_TOKEN))
  })

  test("mask again on a context switch", async () => {
    const runner = createFakeRunner()
    const old = playScenario(runner, "healthy-install")
    const next = playScenario(runner, "throwaway-environments", "solo-01")
    const store = createStore(old.context)
    const sources = startSources({ runner, context: old.context, store })
    let app: TestApp | undefined
    let settling = true
    const viewer = createViewer({
      runner,
      context: old.context,
      store,
      sources,
      platform: "darwin",
      quit: () => {},
      redraw: () => {
        app?.frame.redraw()
        if (settling) {
          app?.settle()
        }
      },
    })
    app = createTestApp({ ...viewer, ...WHOLE })
    await flush()
    const environment = { type: "MODIFIED", object: environmentWith(ENVIRONMENT_PASSWORD, REQUEST_TOKEN) }
    old.print("watch.workshopenvironments", environment)
    runner.on(environmentRead(old)).returns(JSON.stringify(environment.object))
    press(app, "down", "down", "4", "tab", "x")
    await flush()
    assert.ok(app.screen().join("\n").includes(REQUEST_TOKEN))

    // To solo-01 with the picker, from the tree, its changes drawn on the next read, as runApp draws them.
    press(app, "shift+tab", "c")
    await flush()
    app.press("down")
    settling = false
    app.press("enter")
    settling = true
    await flush()
    next.print("watch.workshopenvironments", environment)
    press(app, "down", "down", "4")
    assert.match(app.screen()[0] ?? "", /^ context solo-01\b/)
    assert.deepEqual(shownObject(app), maskedEnvironment())
    assert.ok(!app.screen().join("\n").includes(REQUEST_TOKEN))
  })
})
