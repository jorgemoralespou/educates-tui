import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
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

/** The column of the details pane's left border: the second box on the explorer's top row. */
function detailsColumn(app: TestApp) {
  const top = app.screen()[1] ?? ""
  const corner = top.indexOf("╭", 1)
  assert.ok(corner > 0, "the explorer's top row has two boxes")
  return corner
}

/** The details pane's rows inside its border, with each run of spaces made one. */
function pane(app: TestApp) {
  const x = detailsColumn(app)
  return app
    .screen()
    .slice(2)
    .map((line) => line.slice(x + 1).replace(/│\s*$/, "").replace(/\s+/g, " ").trim())
}

/** The details pane's title, in its top border. */
function title(app: TestApp) {
  const top = (app.screen()[1] ?? "").slice(detailsColumn(app))
  return top.replace(/^╭─*\s*/, "").replace(/\s*─*╮$/, "")
}

describe("the details pane", () => {
  test("sits beside the tree, with a Status tab", async () => {
    const { app } = await open("healthy-install")
    const tree = app.find("Explorer")
    assert.equal(tree?.y, 1)
    const x = detailsColumn(app)
    assert.ok(x >= 30 && x <= 60, `the details pane starts at column ${x}`)
    assert.equal(title(app), "Details")
    assert.equal(pane(app)[0], "Status")
  })

  test("1 and a click open the Status tab", async () => {
    const { app } = await open("healthy-install")
    const status = app.find("Status")
    assert.ok(status)
    app.press("1")
    assert.ok(app.cell(status.x, status.y).underline, "the open tab is drawn as active")
    app.click(status.x + 1, status.y)
    assert.ok(app.cell(status.x, status.y).underline)
  })
})
