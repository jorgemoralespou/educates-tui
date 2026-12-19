import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp, runApp } from "tui"
import { launch } from "../launch.ts"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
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
      "k move up · j move down · l expand · h collapse · ? help · q quit · tab next pane · 1 Status tab · 2 Events tab · 3 Pods tab · 4 YAML tab · c switch context · o open URL · y copy · a hide stream · m maximize stream · / filter stream · f follow node",
    )
  })

  test("follows a terminal resize", async () => {
    const { app } = await open([])
    app.resize(60, 16)
    const screen = app.screen()
    assert.equal(screen.length, 16)
    assert.match(screen[0] ?? "", /\bkind-educates\b/)
    assert.equal(app.find("Explorer")?.y, 1)
    assert.match(screen[15] ?? "", /^ k move up · j move down · .*…$/)
    assert.ok(screen.every((line) => line.length <= 60))
  })

  test("? opens a dialog listing every key, and Esc closes it", async () => {
    // Tall enough for every key.
    const { app, quits } = await open([], kubeconfig(), { columns: 100, rows: 40 })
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
