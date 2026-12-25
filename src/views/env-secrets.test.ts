import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { load } from "js-yaml"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type RecordedDocument, type Scenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>
type RecordedObject = WatchDocument["object"]

/** An env entry as a spec lists it: a plain value, or a reference to a Secret. */
interface EnvEntry {
  name: string
  value?: string
  valueFrom?: unknown
}

/** A screen wide and tall enough for an object's whole YAML, its annotations unwrapped. */
const WHOLE = { columns: 4400, rows: 200 }

// Fake env values whose names look like secrets, and the session's fake dashboard password.
const CLIENT_SECRET = "fake-portal-client-secret" // betterleaks:allow
const SERVICES_PASSWORD = "fake-services-password" // betterleaks:allow
const GIT_TOKEN = "fake-git-token" // betterleaks:allow
const REGISTRY_API_KEY = "fake-registry-api-key" // betterleaks:allow
const SESSION_PASSWORD = "fake-session-dashboard-password" // betterleaks:allow
const API_TOKEN = "fake-environment-api-token" // betterleaks:allow
const COPY_SECRET = "fake-workshop-copy-secret" // betterleaks:allow
const ENVIRONMENT_PASSWORD = "fake-environment-session-password" // betterleaks:allow
const REQUEST_TOKEN = "fake-workshop-request-token" // betterleaks:allow
const REGISTRY_PASSWORD = "fake-workshop-registry-password" // betterleaks:allow
const MASK = "••••••••"

/** What the capture recorded in the place of a secret-looking env value. */
const REDACTED = "REDACTED"

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string) {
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
  app = createTestApp({ ...viewer, ...WHOLE })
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
  return load(tabRows(app).join("\n")) as RecordedObject
}

/** What `value` holds at `path`, keys from its root, or undefined. */
function at(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>(
    (held, key) => (held !== null && typeof held === "object" ? (held as Record<string, unknown>)[key] : undefined),
    value,
  )
}

/** The spec an object's annotation repeats, as JSON. */
function annotated(object: RecordedObject, annotation: string): unknown {
  const text = at(object, "metadata", "annotations", annotation)
  assert.equal(typeof text, "string", `the object has the annotation ${annotation}`)
  return JSON.parse(text as string)
}

/** `env` with the value of each entry named in `values` replaced by its value there. */
function withValues(env: readonly EnvEntry[], values: Record<string, string>): EnvEntry[] {
  return env.map((entry) => (entry.name in values ? { ...entry, value: values[entry.name] } : entry))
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

/** The kopf annotation that repeats a session's and an environment's spec. */
const KOPF = "kopf.zalando.org/last-handled-configuration"

/** The session documents of session-lifecycle, in arrival order. */
function sessionDocuments(scenario: Scenario): RecordedDocument[] {
  return scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
}

/** The recorded session's env, as its first document lists it. */
function recordedEnv(scenario: Scenario): EnvEntry[] {
  const env = at(sessionDocuments(scenario)[0]?.value.object, "spec", "session", "env")
  assert.ok(Array.isArray(env), "the recorded session lists its env")
  return env as EnvEntry[]
}

/** The values the hand-made session's env sets for its entries whose names look like secrets. */
interface SessionEnvSecrets {
  clientSecret: string
  password: string
  token: string
  apiKey: string
}

/** The hand-made session's env secrets, as the cluster holds them. */
const FAKE_SESSION_SECRETS: SessionEnvSecrets = {
  clientSecret: CLIENT_SECRET,
  password: SERVICES_PASSWORD,
  token: GIT_TOKEN,
  apiKey: REGISTRY_API_KEY,
}

/** The hand-made session's env secrets, as the store holds them. */
const MASKED_SESSION_SECRETS: SessionEnvSecrets = { clientSecret: MASK, password: MASK, token: MASK, apiKey: MASK }

/**
 * The recorded session's env with `secrets` as values: its portal client's secret, and entries
 * whose names look like secrets in other cases, one that names a Secret, and one that doesn't
 * look like one.
 */
function fakeSessionEnv(scenario: Scenario, secrets: SessionEnvSecrets): EnvEntry[] {
  return [
    ...withValues(recordedEnv(scenario), { PORTAL_CLIENT_SECRET: secrets.clientSecret }),
    { name: "services_password", value: secrets.password },
    { name: "Git_Token", value: secrets.token },
    { name: "Registry_Api_Key", value: secrets.apiKey },
    { name: "VAULT_SECRET", valueFrom: { secretKeyRef: { name: "vault", key: "secret" } } },
    { name: "GREETING", value: "hello" },
  ]
}

/** The recorded session with `password` for its dashboard and `env` for its env. */
function sessionWith(scenario: Scenario, password: string, env: readonly EnvEntry[]): RecordedObject {
  const recorded = sessionDocuments(scenario)[0]?.value.object
  assert.ok(recorded)
  const session = recorded.spec?.session as Record<string, unknown>
  return withSpec(recorded, { session: { ...session, password, env } })
}

/** The hand-made session, its secret-looking env values fake. */
function fakeSession(scenario: Scenario) {
  return sessionWith(scenario, SESSION_PASSWORD, fakeSessionEnv(scenario, FAKE_SESSION_SECRETS))
}

/** The keys that select session-lifecycle's session in the tree, its environment expanded. */
const TO_SESSION = ["down", "down", "down", "down", "down", "down", "enter", "down"]

/** Opens session-lifecycle with the hand-made session selected and its YAML open. */
async function sessionYaml() {
  const opened = await open("session-lifecycle")
  const { app, scenario } = opened
  scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
  scenario.print("watch.workshopsessions", { type: "MODIFIED", object: fakeSession(scenario) })
  press(app, ...TO_SESSION, "4")
  return opened
}

/** The object named `name` in a scenario's recorded list of `resource`, before the watches started. */
function listed(scenario: string, resource: string, name: string): RecordedObject {
  const file = new URL(`../../test/fixtures/${scenario}/list-before.${resource}.out`, import.meta.url)
  const list = JSON.parse(readFileSync(file, "utf8")) as { items: RecordedObject[] }
  const object = list.items.find((item) => item.metadata.name === name)
  assert.ok(object, `${scenario} lists ${resource} ${name}`)
  return object
}

/**
 * The env of the environment's own spec: a value whose name looks like a secret, an entry that
 * names a Secret, and a plain value.
 */
function environmentEnv(token: string): EnvEntry[] {
  return [
    { name: "API_TOKEN", value: token },
    { name: "DB_Password", valueFrom: { secretKeyRef: { name: "db", key: "password" } } },
    { name: "GREETING", value: "hello" },
  ]
}

/**
 * The name of the env entry whose name holds API_KEY that the recording sets to a plain value, in
 * solo-io-w01's copy of its workshop and in four Workshops.
 */
const RECORDED_API_KEY_NAME = "MOCK_LLM_API_KEY"

/** The entry of `env` named MOCK_LLM_API_KEY, the recorded API key, or undefined. */
function recordedApiKey(env: unknown): EnvEntry | undefined {
  return (Array.isArray(env) ? (env as EnvEntry[]) : []).find((entry) => entry.name === RECORDED_API_KEY_NAME)
}

/** The env of an environment's copy of its workshop, as its status lists it. */
function copyEnvOf(environment: unknown): unknown {
  return at(environment, "status", "educates", "workshop", "spec", "session", "env")
}

/** The env of the environment's copy of its workshop: as recorded, and a value whose name looks like a secret. */
function workshopCopyEnv(recorded: RecordedObject, secret: string): EnvEntry[] {
  const env = copyEnvOf(recorded)
  assert.ok(Array.isArray(env), "the recorded environment's workshop copy lists its env")
  return [...(env as EnvEntry[]), { name: "client_secret", value: secret }]
}

/**
 * The recorded environment solo-io-w01, with fake credentials for its sessions and requests, and
 * `token` and `secret` as secret-looking env values in its spec and its workshop copy.
 */
function environmentWith(token: string, secret: string): RecordedObject {
  const recorded = listed("healthy-install", "workshopenvironments", "solo-io-w01")
  const session = recorded.spec?.session as Record<string, unknown>
  const educates = recorded.status?.educates as Record<string, unknown>
  const workshop = educates.workshop as Record<string, unknown>
  const copied = workshop.spec as Record<string, unknown>
  const copiedSession = copied.session as Record<string, unknown>
  const environment = withSpec(recorded, {
    session: { ...session, password: ENVIRONMENT_PASSWORD, env: environmentEnv(token) },
    request: { enabled: true, token: REQUEST_TOKEN },
  })
  const copiedEnv = workshopCopyEnv(recorded, secret)
  const copy = { ...workshop, spec: { ...copied, session: { ...copiedSession, env: copiedEnv } } }
  return { ...environment, status: { ...recorded.status, educates: { ...educates, workshop: copy } } }
}

/** Opens healthy-install with the hand-made environment selected and its YAML open. */
async function environmentYaml() {
  const opened = await open("healthy-install")
  opened.scenario.print("watch.workshopenvironments", {
    type: "MODIFIED",
    object: environmentWith(API_TOKEN, COPY_SECRET),
  })
  press(opened.app, "down", "down", "4")
  return opened
}

/** The annotation in which kubectl repeats a Workshop as it was applied. */
const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration"

/** The recorded workshop's env with a value whose name looks like a secret, and the rest as recorded. */
function workshopEnv(password: string): EnvEntry[] {
  const recorded = listed("healthy-install", "workshops", "lab-a01-kagent-getting-started")
  const env = at(recorded, "spec", "session", "env")
  assert.ok(Array.isArray(env), "the recorded workshop lists its env")
  return [...(env as EnvEntry[]), { name: "REGISTRY_PASSWORD", value: password }]
}

/**
 * The recorded workshop lab-a01-kagent-getting-started with `password` in its env, in its spec
 * and its last-applied annotation.
 */
function workshopWith(password: string): RecordedObject {
  const recorded = listed("healthy-install", "workshops", "lab-a01-kagent-getting-started")
  const session = { ...(recorded.spec?.session as Record<string, unknown>), env: workshopEnv(password) }
  const spec = { ...recorded.spec, session }
  const annotations = recorded.metadata.annotations as Record<string, string>
  const applied = JSON.parse(annotations[LAST_APPLIED] ?? "") as RecordedObject
  return {
    ...recorded,
    metadata: {
      ...recorded.metadata,
      annotations: { ...annotations, [LAST_APPLIED]: `${JSON.stringify({ ...applied, spec })}\n` },
      resourceVersion: "1",
    },
    spec,
  }
}

/** The fake values the test objects set, none of which may show. */
const FAKES = [CLIENT_SECRET, SERVICES_PASSWORD, GIT_TOKEN, REGISTRY_API_KEY, API_TOKEN, COPY_SECRET, REGISTRY_PASSWORD]

/** Asserts that none of the fake env values shows on the screen. */
function noneShown(app: TestApp) {
  const screen = app.screen().join("\n")
  for (const fake of FAKES) {
    assert.ok(!screen.includes(fake), `the screen shows ${fake}`)
  }
}

describe("a session's secret-looking env values", () => {
  test("show masked in the recorded session's YAML, in its spec and its annotation, where the capture wrote REDACTED", async () => {
    const { app, scenario } = await open("session-lifecycle")
    const documents = sessionDocuments(scenario)
    // The fourth document is the first whose kopf annotation repeats the spec.
    scenario.releaseThrough((document) => document === documents[3])
    assert.equal(
      (recordedEnv(scenario).find((entry) => entry.name === "PORTAL_CLIENT_SECRET") ?? {}).value,
      REDACTED,
      "the capture recorded the portal client's secret as REDACTED",
    )
    press(app, ...TO_SESSION, "4")
    const shown = shownObject(app)
    const expected = withValues(recordedEnv(scenario), { PORTAL_CLIENT_SECRET: MASK })
    assert.deepEqual(at(shown, "spec", "session", "env"), expected)
    assert.deepEqual(at(annotated(shown, KOPF), "spec", "session", "env"), expected)
  })

  test("show masked in its YAML, whatever their names' case, and the other entries as they are", async () => {
    const { app, scenario } = await sessionYaml()
    noneShown(app)
    const expected = fakeSessionEnv(scenario, MASKED_SESSION_SECRETS)
    const shown = shownObject(app)
    assert.deepEqual(at(shown, "spec", "session", "env"), expected)
    assert.deepEqual(at(annotated(shown, KOPF), "spec", "session", "env"), expected)
  })

  test("never reach the store", async () => {
    const { scenario, store } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    scenario.print("watch.workshopsessions", { type: "MODIFIED", object: fakeSession(scenario) })
    const name = fakeSession(scenario).metadata.name
    const id = `WorkshopSession/${name}`
    assert.ok(store.object(id))
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    for (const fake of FAKES) {
      assert.ok(!held.includes(fake), `the store holds ${fake}`)
    }
  })

  test("stay masked when x reveals the session's password, read with them, and a copy holds none", async () => {
    const { app, runner, scenario } = await sessionYaml()
    const name = fakeSession(scenario).metadata.name
    const read = scenario.line(["get", "workshopsessions.training.educates.dev", name, "-o", "json"])
    runner.on(read).returns(JSON.stringify(fakeSession(scenario)))
    runner.on("pbcopy").returns("")
    press(app, "tab", "x")
    await flush()
    assert.ok(runner.started.includes(read), "x read the session")
    const shown = shownObject(app)
    assert.equal(at(shown, "spec", "session", "password"), SESSION_PASSWORD, "x shows the password")
    assert.deepEqual(at(shown, "spec", "session", "env"), fakeSessionEnv(scenario, MASKED_SESSION_SECRETS))
    noneShown(app)
    app.press("y")
    await flush()
    assert.ok(runner.stdin.length > 0, "y copied the session's name")
    for (const fake of FAKES) {
      assert.ok(!runner.stdin.some((written) => written.text.includes(fake)), `a copy holds ${fake}`)
    }
  })
})

describe("an environment's secret-looking env values", () => {
  test("show masked in its YAML, in its spec, its annotation and its workshop copy, and the other entries as they are", async () => {
    const { app } = await environmentYaml()
    noneShown(app)
    const shown = shownObject(app)
    const recorded = listed("healthy-install", "workshopenvironments", "solo-io-w01")
    assert.deepEqual(at(shown, "spec", "session", "env"), environmentEnv(MASK))
    assert.deepEqual(at(annotated(shown, KOPF), "spec", "session", "env"), environmentEnv(MASK))
    assert.deepEqual(
      at(shown, "status", "educates", "workshop", "spec", "session", "env"),
      withValues(workshopCopyEnv(recorded, MASK), { [RECORDED_API_KEY_NAME]: MASK }),
    )
  })

  test("show masked the API key that the recorded workshop copy sets", async () => {
    const { app } = await environmentYaml()
    const recorded = listed("healthy-install", "workshopenvironments", "solo-io-w01")
    const value = recordedApiKey(copyEnvOf(recorded))?.value
    assert.ok(typeof value === "string" && value !== "" && value !== MASK, "the recording sets the API key's value")
    assert.equal(recordedApiKey(copyEnvOf(shownObject(app)))?.value, MASK)
    assert.ok(!app.screen().join("\n").includes(value), "the screen shows the recorded API key's value")
  })

  test("never reach the store", async () => {
    const { scenario, store } = await open("healthy-install")
    const environment = environmentWith(API_TOKEN, COPY_SECRET)
    scenario.print("watch.workshopenvironments", { type: "MODIFIED", object: environment })
    const id = "WorkshopEnvironment/solo-io-w01"
    assert.ok(store.object(id))
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    for (const fake of [API_TOKEN, COPY_SECRET]) {
      assert.ok(!held.includes(fake), `the store holds ${fake}`)
    }
  })

  test("stay masked when x reveals the environment's password and request token, read with them", async () => {
    const { app, runner, scenario } = await environmentYaml()
    const read = scenario.line(["get", "workshopenvironments.training.educates.dev", "solo-io-w01", "-o", "json"])
    runner.on(read).returns(JSON.stringify(environmentWith(API_TOKEN, COPY_SECRET)))
    press(app, "tab", "x")
    await flush()
    assert.ok(runner.started.includes(read), "x read the environment")
    const shown = shownObject(app)
    assert.equal(at(shown, "spec", "session", "password"), ENVIRONMENT_PASSWORD, "x shows the password")
    assert.equal(at(shown, "spec", "request", "token"), REQUEST_TOKEN, "x shows the request token")
    assert.deepEqual(at(shown, "spec", "session", "env"), environmentEnv(MASK))
    noneShown(app)
  })
})

describe("a workshop's secret-looking env values", () => {
  test("show masked in its YAML, in its spec and its last-applied annotation, and the other entries as they are", async () => {
    const { app, scenario } = await open("healthy-install")
    scenario.print("watch.workshops", { type: "MODIFIED", object: workshopWith(REGISTRY_PASSWORD) })
    press(app, "end", "enter", "down", "4")
    noneShown(app)
    const shown = shownObject(app)
    assert.deepEqual(at(shown, "spec", "session", "env"), workshopEnv(MASK))
    assert.deepEqual(at(annotated(shown, LAST_APPLIED), "spec", "session", "env"), workshopEnv(MASK))
  })

  test("show masked the API key that a recorded workshop sets, in its spec and its last-applied annotation", async () => {
    const { app } = await open("healthy-install")
    const recorded = listed("healthy-install", "workshops", "lab-a01-llm-consumption")
    const value = recordedApiKey(at(recorded, "spec", "session", "env"))?.value
    assert.ok(typeof value === "string" && value !== "" && value !== MASK, "the recording sets the API key's value")
    press(app, "end", "enter", "down", "down", "4")
    const shown = shownObject(app)
    assert.equal(at(shown, "metadata", "name"), "lab-a01-llm-consumption")
    assert.equal(recordedApiKey(at(shown, "spec", "session", "env"))?.value, MASK)
    assert.equal(recordedApiKey(at(annotated(shown, LAST_APPLIED), "spec", "session", "env"))?.value, MASK)
    assert.ok(!app.screen().join("\n").includes(value), "the screen shows the recorded API key's value")
  })

  test("never reach the store, and x reads nothing on its YAML", async () => {
    const { app, runner, scenario, store } = await open("healthy-install")
    scenario.print("watch.workshops", { type: "MODIFIED", object: workshopWith(REGISTRY_PASSWORD) })
    const id = "Workshop/lab-a01-kagent-getting-started"
    assert.ok(store.object(id))
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    assert.ok(!held.includes(REGISTRY_PASSWORD), "the store holds the registry password")
    press(app, "end", "enter", "down", "4", "tab", "x")
    await flush()
    const read = (line: string) => line.includes(" get workshops.training.educates.dev lab-")
    assert.ok(!runner.started.some(read), "x read the workshop")
    noneShown(app)
  })
})
