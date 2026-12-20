import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp, runApp } from "tui"
import { launch } from "../launch.ts"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { RESOURCES, startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

/** A runner whose kubeconfig has two contexts, the first of them current. */
function kubeconfig(): FakeRunner {
  const runner = createFakeRunner()
  runner.on("kubectl config current-context").returns("kind-educates\n")
  runner.on("kubectl config get-contexts -o name").returns("kind-educates\nkind-other\n")
  return runner
}

/** Launches the app as `educates-tui <argv>` on a test screen. */
async function open(argv: string[], runner = kubeconfig(), size = { columns: 100, rows: 30 }) {
  const launched = await launch(argv, runner)
  assert(launched.kind === "view")
  let quits = 0
  const viewer = createViewer({
    runner,
    context: launched.context,
    store: createStore(),
    quit: () => quits++,
    redraw: () => {},
  })
  const app = createTestApp({ ...viewer, ...size })
  return { app, runner, quits: () => quits }
}

describe("the viewer", () => {
  afterEach(() => mock.timers.reset())

  test("launches on the current context and names it in the strip", async () => {
    const { app } = await open([])
    assert.match(app.screen()[0] ?? "", /\bkind-educates\b/)
  })

  test("launches on the context --context names, without asking for the current one", async () => {
    const { app, runner } = await open(["--context", "kind-other"])
    assert.match(app.screen()[0] ?? "", /\bkind-other\b/)
    assert.doesNotMatch(app.screen()[0] ?? "", /\bkind-educates\b/)
    assert.deepEqual(runner.started, ["kubectl config get-contexts -o name"])
  })

  test("splits the screen into the strip, the explorer, the stream and the help line", async () => {
    const { app } = await open([], kubeconfig(), { columns: 280, rows: 30 })
    const explorer = app.find("Explorer")
    const stream = app.find("Activity")
    assert.equal(explorer?.y, 1)
    assert.ok(stream && stream.y > 1 && stream.y < 28, `the stream pane starts at row ${stream?.y}`)
    assert.equal(
      app.screen()[29]?.trim(),
      // The Portals root is selected, which has only the Status and no URL.
      "↑↓ move · enter expand · y copy · c context · ? keys · q quit",
    )
  })

  test("follows a terminal resize", async () => {
    const { app } = await open([])
    app.resize(60, 16)
    const screen = app.screen()
    assert.equal(screen.length, 16)
    assert.match(screen[0] ?? "", /\bkind-educates\b/)
    assert.equal(app.find("Explorer")?.y, 1)
    assert.match(screen[15] ?? "", /^ ↑↓ move · enter expand · .*…$/)
    assert.ok(screen.every((line) => line.length <= 60))
  })

  test("? opens a dialog listing every key, and Esc closes it", async () => {
    // Tall enough for every key.
    const { app, quits } = await open([], kubeconfig(), { columns: 100, rows: 50 })
    app.press("?")
    const keys = app.find("Keys")
    assert.ok(keys, "the dialog is open")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["? help", "q, ctrl+c quit", "c switch context", "enter switch to it", "escape close"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the dialog lists "${row}"`,
      )
    }

    app.press("escape")
    assert.equal(app.find("Keys"), null)
    assert.equal(quits(), 0)
  })

  for (const key of ["q", "ctrl+c"]) {
    test(`${key} quits and stops every subprocess the runner started`, async () => {
      const { app, runner, quits } = await open([])
      runner.on("kubectl get workshops.training.educates.dev --watch").hangs()
      runner.on("kubectl get trainingportals.training.educates.dev --watch").hangs()
      runner.start("kubectl", ["get", "workshops.training.educates.dev", "--watch"])
      runner.start("kubectl", ["get", "trainingportals.training.educates.dev", "--watch"])

      app.press(key)
      assert.deepEqual(runner.stopped, [
        "kubectl get workshops.training.educates.dev --watch",
        "kubectl get trainingportals.training.educates.dev --watch",
      ])
      assert.deepEqual(runner.running(), [])
      assert.equal(quits(), 1)
    })
  }

  test("q stops the watches waiting to try again, so none starts once the app has quit", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const runner = createFakeRunner()
    // Every list fails as kubectl does when it can't reach the API server, and waits to try again.
    const scenario = playScenario(runner, "failing-watch")
    for (const { resource } of RESOURCES) {
      runner.on(scenario.line(["get", resource, "-o", "json"])).fails("error: the server is unreachable\n", 1)
    }
    const store = createStore(scenario.context)
    const sources = startSources({ runner, context: scenario.context, store })
    const viewer = createViewer({ runner, context: scenario.context, store, sources, quit: () => {}, redraw: () => {} })
    const app = createTestApp({ ...viewer, columns: 100, rows: 30 })
    await flush()
    const started = runner.started.length

    app.press("q")
    mock.timers.tick(60_000)
    await flush()
    assert.deepEqual(runner.started.slice(started), [])
  })

  test("asks the terminal for mouse clicks and the wheel, without motion", async () => {
    const launched = await launch([], kubeconfig())
    assert(launched.kind === "view")
    let written = ""
    const app = runApp({
      ...createViewer({
        runner: createFakeRunner(),
        context: launched.context,
        store: createStore(),
        quit: () => {},
        redraw: () => {},
      }),
      output: { isTTY: true, columns: 80, rows: 24, write: (bytes) => (written += String(bytes)) },
      input: { on: () => {}, resume: () => {}, pause: () => {} },
    })
    app.settle()
    app.stop()
    // xterm's mouse modes: 1000 reports presses, releases and the wheel; 1002 adds drags and
    // 1003 every motion.
    assert.ok(written.includes("\x1b[?1000h"), "clicks and the wheel are reported")
    assert.ok(!written.includes("\x1b[?1002h") && !written.includes("\x1b[?1003h"), "motion is not")
  })

  test("q quits from the help dialog too", async () => {
    const { app, quits } = await open([])
    app.press("?")
    app.press("q")
    assert.equal(quits(), 1)
  })
})

type TestApp = ReturnType<typeof createTestApp>

/**
 * The full help's dialog as drawn: the rows of its border, the columns of its sides, and the
 * rows inside them with the trailing spaces cut.
 */
function fullHelp(app: TestApp) {
  const screen = app.screen()
  const top = screen.findIndex((line) => line.includes("╭ Keys "))
  assert.ok(top >= 0, "the full help is open")
  const left = screen[top]?.indexOf("╭ Keys ") ?? -1
  const right = screen[top]?.indexOf("╮", left) ?? -1
  const bottom = screen.findIndex((line, y) => y > top && line[left] === "╰")
  const rows = screen.slice(top + 1, bottom).map((line) => line.slice(left + 1, right).trimEnd())
  return { top, bottom, left, right, rows }
}

/** A row of the full help without its scroll bar, its runs of spaces made one. */
function key(row: string) {
  return row.replace(/┃$/, "").trim().replace(/\s+/g, " ")
}

describe("the full help", () => {
  test("fits a screen shorter than its keys, and Up and Down scroll them, with a bar showing there is more", async () => {
    // Every key, on a screen tall enough for them.
    const { app } = await open([], kubeconfig(), { columns: 100, rows: 60 })
    app.press("?")
    const every = fullHelp(app).rows.map(key)
    app.press("escape")

    app.resize(100, 30)
    app.press("?")
    const shown = fullHelp(app)
    assert.equal(shown.top, 0)
    assert.equal(shown.bottom, 29, "the dialog is as tall as the screen")
    assert.deepEqual(shown.rows.map(key), every.slice(0, 28))
    assert.ok(shown.rows.some((row) => row.endsWith("┃")), "a scroll bar shows there is more")

    app.press("down")
    assert.deepEqual(fullHelp(app).rows.map(key), every.slice(1, 29), "Down scrolls a row")
    app.press("up")
    assert.deepEqual(fullHelp(app).rows.map(key), every.slice(0, 28), "Up scrolls back")

    for (let presses = 1; presses <= every.length - 28; presses++) {
      app.press("down")
      assert.deepEqual(fullHelp(app).rows.map(key), every.slice(presses, presses + 28), `Down ${presses} times`)
    }
    assert.equal(fullHelp(app).rows.map(key).at(-1), every.at(-1), "Down reaches the last key")
    app.press("down")
    assert.deepEqual(fullHelp(app).rows.map(key), every.slice(-28), "the last key stays at the bottom")
  })

  test("is drawn whole and centred, without a scroll bar, on a screen tall enough for its keys", async () => {
    const { app } = await open([], kubeconfig(), { columns: 100, rows: 50 })
    app.press("?")
    const shown = fullHelp(app)
    // 43 keys, between the border's rows, in a dialog 67 columns wide.
    assert.deepEqual(
      { top: shown.top, bottom: shown.bottom, left: shown.left, right: shown.right, rows: shown.rows.length },
      { top: 2, bottom: 46, left: 16, right: 82, rows: 43 },
    )
    assert.equal(shown.rows[0], " ?          help")
    assert.equal(shown.rows.at(-1), " escape     close")
    assert.ok(!shown.rows.some((row) => row.endsWith("┃")), "no scroll bar")
  })

  for (const close of ["escape", "?"]) {
    test(`closes on ${close} once scrolled, and opens again at its first key`, async () => {
      const { app, quits } = await open([])
      app.press("?")
      app.press("down")
      app.press(close)
      assert.equal(app.find("Keys"), null)
      app.press("?")
      assert.equal(key(fullHelp(app).rows[0] ?? ""), "? help")
      assert.equal(quits(), 0)
    })
  }
})
