import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp, widthOf } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** The screen the help line has to fit: 100 columns, the line inside a column's margin at each end. */
const SCREEN = { columns: 100, rows: 30 }

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 19, 16, 56, 25).getTime() })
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
    redraw: () => {
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, ...SCREEN })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario }
}

/** Presses each key in turn. */
function press(app: TestApp, ...keys: string[]) {
  for (const key of keys) {
    app.press(key)
  }
}

/** The help line, the screen's last row, which has to fit whole: drawHelp cuts a longer one with an ellipsis. */
function helpLine(app: TestApp) {
  const line = app.screen().at(-1)?.trim() ?? ""
  assert.ok(!line.endsWith("…") && widthOf(line) <= SCREEN.columns - 2, `the help line fits: ${line}`)
  return line
}

describe("the help line", () => {
  afterEach(() => mock.timers.reset())

  test("names the tree's keys, then the selected portal's, in short", async () => {
    const { app } = await open("healthy-install")
    app.press("down")
    assert.equal(
      helpLine(app),
      "↑↓ move · enter expand · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit",
    )
  })

  test("fits on the tree, for every kind of node", async () => {
    const { app, scenario } = await open("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    // Up to the session's URL.
    scenario.releaseThrough((document) => document === sessions[3])
    const lines = new Map<string, string>()
    const read = (node: string) => lines.set(node, helpLine(app))
    read("the Portals root")
    press(app, "down", "down", "down", "down", "down", "down")
    read("an environment")
    press(app, "enter", "down")
    read("a session")
    press(app, "end")
    read("the Workshops root")
    press(app, "enter", "down")
    read("a workshop")
    assert.deepEqual(Object.fromEntries(lines), {
      "the Portals root": "↑↓ move · enter expand · y copy · c context · ? keys · q quit",
      "an environment": "↑↓ move · enter expand · ←→ tab · 1-4 tab · y copy · c context · ? keys · q quit",
      "a session": "↑↓ move · enter expand · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit",
      "the Workshops root": "↑↓ move · enter expand · y copy · c context · ? keys · q quit",
      "a workshop": "↑↓ move · enter expand · ←→ tab · 1/4 tab · y copy · c context · ? keys · q quit",
    })
  })

  test("fits on each of a portal's tabs, the Status's as the ticket gives it", async () => {
    const { app, runner } = await open("healthy-install")
    // The Pods tab's watch, which the recording doesn't hold.
    runner.on("kubectl --context kind-educates get pods -n solo-io-ui -o json").returns('{"items": []}\n')
    runner.on("kubectl --context kind-educates get pods -n solo-io-ui --watch --output-watch-events -o json").hangs()
    press(app, "down", "tab")
    const lines = ["Status", "Events", "Pods", "YAML"].map((tab) => {
      const line = helpLine(app)
      app.press("right")
      return [tab, line]
    })
    assert.deepEqual(Object.fromEntries(lines), {
      Status: "↑↓ field · home/end first/last · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit",
      Events: "↑↓ move · w wrap · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit",
      Pods: "↑↓ move · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit",
      YAML: "↑↓ scroll · w wrap · ←→ tab · 1-4 tab · o open · y copy · c context · ? keys · q quit",
    })
  })

  test("names the sideways scroll in the place of the tabs' keys while a view is unwrapped, Up and Down's with it when both scroll", async () => {
    const { app } = await open("healthy-install")
    press(app, "down", "2", "tab", "w")
    const events = helpLine(app)
    press(app, "w", "4", "w")
    const yaml = helpLine(app)
    press(app, "w", "tab", "w")
    const stream = helpLine(app)
    assert.deepEqual(
      { events, yaml, stream },
      {
        events: "↑↓ move · ←→ scroll · w wrap · 1-4 tab · o open · y copy · c context · ? keys · q quit",
        yaml: "↑↓←→ scroll · w wrap · 1-4 tab · o open · y copy · c context · ? keys · q quit",
        stream: "↑↓←→ scroll · w wrap · / filter · f follow · m maximize · a hide · c context · ? keys · q quit",
      },
    )
  })

  test("fits on a workshop's Status and YAML, and on the strip's", async () => {
    const { app } = await open("healthy-install")
    press(app, "end", "enter", "down", "tab")
    const workshop = [helpLine(app)]
    app.press("right")
    workshop.push(helpLine(app))
    app.press("shift+tab")
    app.press("shift+tab")
    assert.equal(app.focused(), "strip/content")
    app.press("1")
    const strip = [helpLine(app)]
    app.press("right")
    strip.push(helpLine(app))
    app.press("w")
    strip.push(helpLine(app))
    assert.deepEqual(workshop, [
      "↑↓ field · home/end first/last · ←→ tab · 1/4 tab · y copy · c context · ? keys · q quit",
      "↑↓ scroll · w wrap · ←→ tab · 1/4 tab · y copy · c context · ? keys · q quit",
    ], "a workshop's")
    // The YAML's own viewport takes Home and End too, which only the strip's line names.
    assert.deepEqual(strip, [
      "↑↓ field · home/end first/last · ←→ tab · 1/4 tab · y copy · c context · ? keys · q quit",
      "↑↓ scroll · home/end top/bottom · w wrap · ←→ tab · 1/4 tab · y copy · c context · ? keys · q quit",
      "↑↓←→ scroll · home/end top/bottom · w wrap · 1/4 tab · y copy · c context · ? keys · q quit",
    ], "the strip's")
  })

  test("names only the filter's keys while it is typed in", async () => {
    const { app } = await open("healthy-install")
    app.press("/")
    assert.equal(helpLine(app), "enter keep filter · escape clear filter")
  })

  test("leaves every key, with its whole description, to the full help", async () => {
    const { app } = await open("healthy-install")
    // Tall enough for every key.
    app.resize(SCREEN.columns, 50)
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    const rows = [
      "? help",
      "q, ctrl+c quit",
      "tab next pane",
      "1 Status tab",
      "2 Events tab",
      "3 Pods tab",
      "4 YAML tab",
      "c switch context",
      "o open URL",
      "y copy",
      "a hide stream",
      "m maximize stream",
      "/ filter stream",
      "f follow node",
      "up move up",
      "down move down",
      "enter expand or collapse",
      "up previous field",
      "home first field",
      "end last field",
      "up previous event",
      "up previous pod",
      "up scroll up",
      "home scroll to the top",
      "end scroll to the bottom",
      "left previous tab",
      "right next tab",
      "w wrap or unwrap long lines",
      "x reveal or mask an access code, password or token",
      "left scroll an unwrapped view left",
      "right scroll an unwrapped view right",
      "enter keep filter",
      "escape clear filter",
      "up previous context",
      "enter switch to it",
      "escape close",
    ]
    for (const row of rows) {
      assert.ok(
        lines.some((line) => line.includes(`│ ${row} `)),
        `the full help lists "${row}"`,
      )
    }
  })

  test("names the stream's own keys while the stream has the focus, and none of the node's", async () => {
    const { app } = await open("healthy-install")
    press(app, "down", "tab", "tab")
    assert.equal(app.focused(), "stream/viewport")
    assert.equal(helpLine(app), "↑↓ scroll · w wrap · / filter · f follow · m maximize · a hide · c context · ? keys · q quit")
  })
})
