import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { load } from "js-yaml"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string, size = { columns: 120, rows: 30 }) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore()
  let app: TestApp | undefined
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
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
  return { app, scenario }
}

/** The open tab's label, which the tab row draws underlined. */
function openTab(app: TestApp) {
  const x = detailsColumn(app)
  const row = app.screen()[2] ?? ""
  let label = ""
  for (let at = x + 1; at < row.length; at++) {
    if (app.cell(at, 2).underline) {
      label += row[at]
    }
  }
  return label.trim()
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

type RecordedObject = WatchDocument["object"]

/** The object named `name` in a scenario's recorded list of `resource`, before the watches started. */
function listed(scenario: string, resource: string, name: string): RecordedObject {
  const file = new URL(`../../test/fixtures/${scenario}/list-before.${resource}.out`, import.meta.url)
  const list = JSON.parse(readFileSync(file, "utf8")) as { items: RecordedObject[] }
  const object = list.items.find((item) => item.metadata.name === name)
  assert.ok(object, `${scenario} lists ${resource} ${name}`)
  return object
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
    return { ...record, value: "••••••••" } as T
  }
  return Object.fromEntries(Object.entries(record).map(([key, held]) => [key, withRecordedApiKeyMasked(held)])) as T
}

/** A recorded object as the YAML tab shows it: without its managed fields. */
function withoutManagedFields(object: RecordedObject) {
  const { managedFields: _managedFields, ...metadata } = object.metadata
  return { ...object, metadata }
}

/** A screen wide and tall enough for an object's whole YAML, its longest annotation unwrapped. */
const WHOLE = { columns: 2400, rows: 200 }

describe("the YAML tab", () => {
  test("4 opens it, showing the selected portal as kubectl prints it", async () => {
    const { app } = await open("healthy-install", { columns: 120, rows: 240 })
    app.press("down")
    app.press("4")
    const tab = app.find("YAML")
    assert.ok(tab)
    assert.ok(app.cell(tab.x, tab.y).underline, "the YAML tab is drawn as the open one")
    const rows = tabRows(app)
    assert.deepEqual(rows.slice(0, 5), [
      "apiVersion: training.educates.dev/v1beta1",
      "kind: TrainingPortal",
      "metadata:",
      "  annotations:",
      "    kopf.zalando.org/last-handled-configuration: |",
    ])
    const at = rows.indexOf('  creationTimestamp: "2026-12-17T09:21:06Z"')
    assert.ok(at > 0, "the metadata holds the portal's creation time")
    assert.deepEqual(rows.slice(at, at + 28), [
      '  creationTimestamp: "2026-12-17T09:21:06Z"',
      "  generation: 2",
      "  labels:",
      "    educates-sites.educates.dev/site: solo-io",
      "  name: solo-io",
      '  resourceVersion: "1304890"',
      "  uid: b9c6dd0f-6d18-4d3c-87f8-ace698cf5742",
      "spec:",
      "  portal:",
      "    logo: /static/workshops/theme/logo.svg",
      "    registration:",
      "      enabled: false",
      "      type: one-step",
      "    sessions:",
      "      anonymous: 1",
      "    theme:",
      "      name: solo-io-theme",
      "    updates:",
      "      workshop: true",
      "    workshop:",
      "      defaults:",
      "        capacity: 5",
      "        expires: 60m",
      "        initial: 1",
      "        orphaned: 5m",
      "        reserved: 1",
      "  workshops:",
      "  - initial: 0",
    ])
    const end = rows.indexOf("status:")
    assert.deepEqual(rows.slice(end, end + 9), [
      "status:",
      "  educates:",
      "    credentialSecrets:",
      "      admin: training-portal-admin-credentials",
      "      robot: training-portal-robot-credentials",
      "    namespace: solo-io-ui",
      "    phase: Running",
      "    url: https://solo-io-ui.default.educates.test",
      "",
    ])
  })

  test("shows a portal whole, the fields its type doesn't declare included", async () => {
    const { app } = await open("healthy-install", WHOLE)
    app.press("down")
    app.press("4")
    const expected = listed("healthy-install", "trainingportals", "solo-io")
    assert.deepEqual(load(tabRows(app).join("\n")), expected)
  })

  test("shows an environment whole", async () => {
    const { app } = await open("healthy-install", WHOLE)
    app.press("down")
    app.press("down")
    app.press("4")
    const expected = withRecordedApiKeyMasked(listed("healthy-install", "workshopenvironments", "solo-io-w01"))
    assert.deepEqual(load(tabRows(app).join("\n")), expected)
  })

  test("shows a session whole, without the managed fields its watch event carries, its password and its portal client's secret masked", async () => {
    const { app, scenario } = await open("session-lifecycle", WHOLE)
    const added = scenario.documents.find((document) => document.watch === "watch.workshopsessions")
    assert.ok(added)
    const recorded = added.value.object
    assert.ok(Array.isArray(recorded.metadata.managedFields), "the recorded session carries its managed fields")
    scenario.releaseThrough((document) => document === added)
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down", "4"]) {
      app.press(key)
    }
    const rows = tabRows(app)
    assert.ok(!rows.some((row) => row.includes("managedFields") || row.includes("f:metadata")), "no managed field is shown")
    // The capture recorded the session's password and its portal client's secret as REDACTED,
    // which the store masks as it would the real values.
    const recordedSession = recorded.spec?.session as Record<string, unknown>
    const env = (recordedSession.env as { name: string; value?: string }[]).map((entry) =>
      entry.name === "PORTAL_CLIENT_SECRET" ? { ...entry, value: "••••••••" } : entry,
    )
    const session = { ...recordedSession, password: "••••••••", env }
    assert.deepEqual(load(rows.join("\n")), withoutManagedFields({ ...recorded, spec: { ...recorded.spec, session } }))
  })

  test("shows a workshop whole", async () => {
    // Its last-applied annotation is about 2,500 columns on one line.
    const { app } = await open("healthy-install", { columns: 4400, rows: 200 })
    for (const key of ["end", "enter", "down", "4"]) {
      app.press(key)
    }
    const expected = listed("healthy-install", "workshops", "lab-a01-kagent-getting-started")
    assert.deepEqual(load(tabRows(app).join("\n")), expected)
  })

  test("a click opens it, and 1 goes back to the Status", async () => {
    const { app } = await open("healthy-install")
    app.press("down")
    const tab = app.find("YAML")
    assert.ok(tab)
    app.click(tab.x + 1, tab.y)
    assert.equal(tabRows(app)[0], "apiVersion: training.educates.dev/v1beta1")
    app.press("1")
    assert.match(tabRows(app)[0] ?? "", /^Phase\s+Running$/)
  })

  test("is not there on the Portals root, where 4 leaves the Status open", async () => {
    const { app } = await open("healthy-install")
    app.press("4")
    const tabRow = (app.screen()[2] ?? "").slice(detailsColumn(app))
    assert.match(tabRow, /^│\s+1 Status\s+│$/, "the root's only tab is the Status")
    assert.equal(tabRows(app)[0], "Select a portal, an environment, a session or a workshop to see its")
    app.press("down")
    assert.match(tabRows(app)[0] ?? "", /^Phase\s+Running$/)
  })

  test("wraps a long line at the pane's edge, its rest two columns in from its indentation", async () => {
    const { app, scenario } = await open("healthy-install", { columns: 120, rows: 240 })
    const recorded = listed("healthy-install", "trainingportals", "solo-io")
    const message = "Workshop lab-a01-llm-consumption is not available, so no session of it can start yet."
    scenario.print("watch.trainingportals", {
      type: "MODIFIED",
      object: {
        ...recorded,
        metadata: { ...recorded.metadata, resourceVersion: "1" },
        status: { educates: { ...recorded.status?.educates, message } },
      },
    })
    app.press("down")
    app.press("4")
    const rows = tabRows(app)
    // The pane is 72 columns: 67 inside its border, its padding and the scroll bar's column.
    assert.deepEqual(rows.slice(4, 7), [
      "    kopf.zalando.org/last-handled-configuration: |",
      '      {"spec":{"portal":{"logo":"/static/workshops/theme/logo.svg',
      '        ","registration":{"enabled":false,"type":"one-step"},"sessi',
    ])
    const at = rows.findIndex((row) => row.startsWith("    message:"))
    assert.deepEqual(rows.slice(at, at + 2), [
      "    message: Workshop lab-a01-llm-consumption is not available,",
      "      so no session of it can start yet.",
    ])
  })
})

describe("the YAML tab's scrolling", () => {
  test("scrolls with the arrows and the wheel, and j and k do nothing", async () => {
    const { app } = await open("healthy-install")
    app.press("down")
    app.press("4")
    app.press("tab")
    const first = () => tabRows(app)[0]
    assert.equal(first(), "apiVersion: training.educates.dev/v1beta1")
    app.press("down")
    assert.equal(first(), "kind: TrainingPortal")
    app.press("down")
    assert.equal(first(), "metadata:")
    app.press("up")
    assert.equal(first(), "kind: TrainingPortal")
    app.press("up")
    assert.equal(first(), "apiVersion: training.educates.dev/v1beta1")
    app.press("j")
    assert.equal(first(), "apiVersion: training.educates.dev/v1beta1", "j doesn't scroll")
    app.press("down")
    app.press("k")
    assert.equal(first(), "kind: TrainingPortal", "k doesn't scroll")
    app.press("up")
    const at = app.find("apiVersion:")
    assert.ok(at)
    app.wheel(at.x, at.y, "down")
    assert.equal(first(), "  annotations:")
  })

  test("names its keys in the help line while it has the focus, and in the full help", async () => {
    const { app } = await open("healthy-install", { columns: 260, rows: 30 })
    const help = () => app.screen()[29]?.trim() ?? ""
    app.press("down")
    app.press("4")
    app.press("tab")
    assert.equal(help(), "↑↓ scroll · w wrap · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit")
    app.press("1")
    assert.ok(help().startsWith("↑↓ field · "), help())
    // Tall enough for every key.
    app.resize(260, 50)
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["up scroll up", "down scroll down", "4 YAML tab"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the full help lists "${row}"`,
      )
    }
  })

  test("keeps the focus in the details pane when 4 opens it from the Status", async () => {
    const { app } = await open("healthy-install", { columns: 160, rows: 30 })
    app.press("down")
    app.press("tab")
    app.press("4")
    assert.ok(app.screen()[29]?.trim().startsWith("↑↓ scroll"), "the help line names the YAML's keys")
    app.press("down")
    assert.equal(tabRows(app)[0], "kind: TrainingPortal")
    assert.equal(app.find("Explorer")?.y, 1)
  })

  test("starts at the top for each node, and keeps its place while the node is shown", async () => {
    const { app } = await open("healthy-install")
    app.press("down")
    app.press("4")
    app.press("tab")
    app.press("down")
    app.press("down")
    assert.equal(tabRows(app)[0], "metadata:")
    app.press("1")
    app.press("4")
    assert.equal(tabRows(app)[0], "metadata:", "the YAML keeps its place across the tabs")
    app.press("shift+tab")
    app.press("down")
    assert.equal(tabRows(app)[0], "apiVersion: training.educates.dev/v1beta1")
    assert.equal(tabRows(app)[1], "kind: WorkshopEnvironment")
  })
})

describe("the YAML tab, unwrapped", () => {
  /** The portal's kopf annotation, one line of 1,255 columns, cut at the pane's 67 columns. */
  const HANDLED = '      {"spec":{"portal":{"logo":"/static/workshops/theme/logo.svg"…'
  /** The rows the annotation's line wraps onto, as the pane starts. */
  const WRAPPED = [
    '      {"spec":{"portal":{"logo":"/static/workshops/theme/logo.svg',
    '        ","registration":{"enabled":false,"type":"one-step"},"sessi',
  ]

  /** Opens the portal's YAML with the focus in it. */
  async function portalYaml() {
    const opened = await open("healthy-install", { columns: 120, rows: 240 })
    for (const key of ["down", "4", "tab"]) {
      opened.app.press(key)
    }
    return opened
  }

  test("w puts each line on one row, cut at the pane's edge, and w wraps them again", async () => {
    const { app } = await portalYaml()
    assert.deepEqual(tabRows(app).slice(5, 7), WRAPPED, "the YAML starts wrapped")
    app.press("w")
    assert.deepEqual(tabRows(app).slice(4, 7), [
      "    kopf.zalando.org/last-handled-configuration: |",
      HANDLED,
      "    kubectl.kubernetes.io/last-applied-configuration: |",
    ])
    app.press("w")
    assert.deepEqual(tabRows(app).slice(5, 7), WRAPPED)
  })

  test("scrolls sideways with Right and Left, half the pane at a time, in the place of cycling the tabs", async () => {
    const { app } = await portalYaml()
    app.press("w")
    const annotations = () => [tabRows(app)[5], tabRows(app)[7]]
    app.press("right")
    assert.deepEqual(annotations(), [
      '/static/workshops/theme/logo.svg","registration":{"enabled":false,…',
      'cates.dev/v1beta1","kind":"TrainingPortal","metadata":{"annotation…',
    ])
    assert.equal(tabRows(app)[1], "", "a line shorter than the offset shows nothing")
    assert.equal(openTab(app), "4 YAML", "the YAML stays open")
    app.press("left")
    assert.deepEqual(annotations(), [HANDLED, '      {"apiVersion":"training.educates.dev/v1beta1","kind":"Traini…'])
    app.press("left")
    assert.equal(tabRows(app)[5], HANDLED, "Left stops at the lines' start")

    // The last-applied line, 1,358 columns, is the widest: Right stops at its end.
    for (let at = 0; at < 50; at++) {
      app.press("right")
    }
    assert.deepEqual(annotations(), ["", 'l":0,"name":"lab-c02-delegate-from-a-coding-agent","reserved":0}]}}'])
    assert.equal(openTab(app), "4 YAML")
  })

  test("w unwraps it only while it has the focus", async () => {
    const { app } = await portalYaml()
    app.press("shift+tab")
    app.press("w")
    assert.deepEqual(tabRows(app).slice(5, 7), WRAPPED, "w from the tree leaves it wrapped")
    app.press("tab")
    app.press("tab")
    app.press("w")
    app.press("shift+tab")
    assert.deepEqual(tabRows(app).slice(5, 7), WRAPPED, "w on the stream leaves it wrapped")
  })

  test("leaves Left and Right to cycle the tabs from the tree, and while wrapped", async () => {
    const { app } = await portalYaml()
    app.press("w")
    app.press("shift+tab")
    app.press("right")
    assert.equal(openTab(app), "1 Status", "Right from the tree cycles the tabs")
    app.press("left")
    assert.equal(openTab(app), "4 YAML")
    app.press("tab")
    app.press("w")
    app.press("right")
    assert.equal(openTab(app), "1 Status", "Right on the wrapped YAML cycles the tabs")
  })
})

describe("the YAML tab, as the object changes", () => {
  /** Opens session-lifecycle with its session added, selected and shown in the YAML tab. */
  async function showSession(size: { columns: number; rows: number }) {
    const opened = await open("session-lifecycle", size)
    const sessions = opened.scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    opened.scenario.releaseThrough((document) => document === sessions[0])
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down", "4"]) {
      opened.app.press(key)
    }
    return { ...opened, sessions }
  }

  test("redraws on a MODIFIED event while it is shown, with no key pressed", async () => {
    const { app, scenario, sessions } = await showSession({ columns: 120, rows: 240 })
    const status = () => {
      const rows = tabRows(app)
      const at = rows.indexOf("status:")
      return at < 0 ? [] : rows.slice(at, at + 4)
    }
    assert.deepEqual(status(), [], "the added session has no status yet")
    assert.ok(tabRows(app).includes('  resourceVersion: "2391496"'))

    scenario.releaseThrough((document) => document === sessions[1])
    assert.deepEqual(status(), [
      "status:",
      "  educates:",
      "    phase: Allocating",
      "    user: solo-io_chpfjccstdud4d7xf376mlfzde",
    ])
    assert.ok(tabRows(app).includes('  resourceVersion: "2391499"'))
  })

  test("keeps its place when the object changes", async () => {
    const { app, scenario, sessions } = await showSession({ columns: 120, rows: 30 })
    app.press("tab")
    app.press("down")
    app.press("down")
    assert.equal(tabRows(app)[0], "metadata:")
    scenario.releaseThrough((document) => document === sessions[1])
    assert.equal(tabRows(app)[0], "metadata:")
  })
})

describe("a portal's inline credentials", () => {
  // Fake values a portal can hold inline: its admin and robot passwords and its robot client's secret.
  const ADMIN = "inline-admin-password" // betterleaks:allow
  const ROBOT = "inline-robot-password" // betterleaks:allow
  const CLIENT = "inline-robot-client-secret" // betterleaks:allow
  const MASK = "••••••••"

  /** The credentials and clients a portal's spec, or its status in older releases, holds inline. */
  function inline(admin: string, robot: string, client: string) {
    return {
      credentials: { admin: { username: "educates", password: admin }, robot: { username: "robot", password: robot } },
      clients: { robot: { id: "robot-client", secret: client } },
    }
  }

  /** The recorded portal with its credentials inline, in its spec, its status and the annotations that repeat its spec. */
  function withInline(admin: string, robot: string, client: string) {
    const recorded = listed("healthy-install", "trainingportals", "solo-io")
    const portal = { ...(recorded.spec?.portal as Record<string, unknown>), ...inline(admin, robot, client) }
    const spec = { ...recorded.spec, portal }
    const applied = { apiVersion: recorded.apiVersion, kind: recorded.kind, metadata: { name: "solo-io" }, spec }
    const handled = { spec, metadata: { labels: { "educates-sites.educates.dev/site": "solo-io" } } }
    return {
      ...recorded,
      metadata: {
        ...recorded.metadata,
        annotations: {
          "kopf.zalando.org/last-handled-configuration": `${JSON.stringify(handled)}\n`,
          "kubectl.kubernetes.io/last-applied-configuration": `${JSON.stringify(applied)}\n`,
        },
        resourceVersion: "1",
      },
      spec,
      status: { educates: { ...recorded.status?.educates, ...inline(admin, robot, client) } },
    }
  }

  test("show masked in the YAML tab, in the spec, the status and the annotations, and nowhere on the screen", async () => {
    // Its annotations repeat its spec on one line of about 2,500 columns.
    const { app, scenario } = await open("healthy-install", { columns: 4400, rows: 200 })
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withInline(ADMIN, ROBOT, CLIENT) })
    app.press("down")
    app.press("4")
    const screen = app.screen().join("\n")
    for (const secret of [ADMIN, ROBOT, CLIENT]) {
      assert.ok(!screen.includes(secret), `the screen shows ${secret}`)
    }
    assert.deepEqual(load(tabRows(app).join("\n")), withInline(MASK, MASK, MASK))
  })

  test("never reach the store", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withInline(ADMIN, ROBOT, CLIENT) })
    const id = "TrainingPortal/solo-io"
    const held = JSON.stringify([store.object(id), store.details(id), store.stream()])
    for (const secret of [ADMIN, ROBOT, CLIENT]) {
      assert.ok(!held.includes(secret), `the store holds ${secret}`)
    }
  })
})
