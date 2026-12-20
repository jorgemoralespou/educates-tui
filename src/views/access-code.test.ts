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

/** A screen wide and tall enough for a portal's whole YAML, its annotations unwrapped. */
const WHOLE = { columns: 4400, rows: 200 }

/** The fake event access code of the hand-made portal. */
const ACCESS_CODE = "fake-event-access-code" // betterleaks:allow
const MASK = "••••••••"

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string, size = { columns: 140, rows: 40 }) {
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

/** The help line, the screen's last row. */
function helpLine(app: TestApp) {
  return (app.screen().at(-1) ?? "").trim()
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

/** The details pane's rows inside its border, without the scroll bar's thumb, with each run of spaces made one. */
function pane(app: TestApp) {
  const x = detailsColumn(app)
  return app
    .screen()
    .slice(2)
    .map((line) =>
      line
        .slice(x + 1)
        .replace(/[│┃]\s*$/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
}

type RecordedObject = WatchDocument["object"]

/** The recorded portal solo-io of healthy-install, as its list holds it. */
function recordedPortal(): RecordedObject {
  const file = new URL("../../test/fixtures/healthy-install/list-before.trainingportals.out", import.meta.url)
  const list = JSON.parse(readFileSync(file, "utf8")) as { items: RecordedObject[] }
  const portal = list.items.find((item) => item.metadata.name === "solo-io")
  assert.ok(portal)
  return portal
}

/**
 * The recorded portal with `code` as its event access code, in its spec and in the annotations
 * that repeat its spec.
 */
function withAccessCode(code: string): RecordedObject {
  const recorded = recordedPortal()
  const spec = { ...recorded.spec, portal: { ...(recorded.spec?.portal as Record<string, unknown>), password: code } }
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
  }
}

describe("a portal's event access code", () => {
  test("shows masked in the YAML tab, in the spec and the annotations, and nowhere on the screen", async () => {
    const { app, scenario } = await open("healthy-install", WHOLE)
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    press(app, "down", "4")
    assert.ok(!app.screen().join("\n").includes(ACCESS_CODE), "the screen shows the access code")
    assert.deepEqual(load(tabRows(app).join("\n")), withAccessCode(MASK))
  })

  test("shows masked in the portal's Status, with the key that reveals it, before the admin password", async () => {
    const { app, scenario } = await open("healthy-install")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    app.press("down")
    const rows = pane(app)
    const at = rows.indexOf("Sessions none")
    assert.deepEqual(rows.slice(at, at + 3), [
      "Sessions none",
      `Access code ${MASK} x reveals it`,
      `Admin password ${MASK} y copies it`,
    ])
    assert.ok(!app.screen().join("\n").includes(ACCESS_CODE))
  })

  test("shows as none in the Status of a portal that sets none, or sets it empty", async () => {
    const { app, scenario } = await open("healthy-install")
    app.press("down")
    assert.ok(pane(app).includes("Access code –"), pane(app).join("\n"))
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode("") })
    assert.ok(pane(app).includes("Access code –"), pane(app).join("\n"))
  })

  test("is not copied by y while it is masked", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    runner.on("pbcopy").returns("")
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    // The access code is the field before the admin password, the last.
    press(app, "down", "tab", "end", "up", "y")
    await flush()
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("never reaches the store", async () => {
    const runner = createFakeRunner()
    const scenario = playScenario(runner, "healthy-install")
    const store = createStore()
    startSources({ runner, context: scenario.context, store })
    await flush()
    scenario.print("watch.trainingportals", { type: "MODIFIED", object: withAccessCode(ACCESS_CODE) })
    const id = "TrainingPortal/solo-io"
    assert.ok(store.object(id), "the store holds the portal")
    const held = JSON.stringify([store.object(id), store.details(id), store.tree(), store.stream()])
    assert.ok(!held.includes(ACCESS_CODE), "the store holds the access code")
  })
})
