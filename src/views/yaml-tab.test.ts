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

describe("the YAML tab", () => {
  test("4 opens it, showing the selected portal as kubectl prints it", async () => {
    const { app } = await open("healthy-install", { columns: 120, rows: 160 })
    app.press("j")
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
})
