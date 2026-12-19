import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

const SIZE = { columns: 140, rows: 30 }

/** Runs the whole app on a recorded scenario on `platform`, up to the end of the first lists. */
async function open(name: string, platform: string, size = SIZE) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore()
  let app: TestApp | undefined
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    platform,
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
  const screen = app.screen()
  return (screen[screen.length - 1] ?? "").trim()
}

describe("y copies", () => {
  test("the selected node's name while the tree has the focus, with pbcopy on macOS", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "j", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "solo-io" }])
    assert.equal(helpLine(app), "Copied solo-io.")
  })

  test("with wl-copy on Linux when it is on the PATH", async () => {
    const { app, runner } = await open("healthy-install", "linux")
    runner.on("wl-copy").returns("")
    press(app, "j", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "wl-copy", text: "solo-io" }])
    assert.equal(helpLine(app), "Copied solo-io.")
  })

  test("with xclip on Linux when wl-copy isn't on the PATH", async () => {
    const { app, runner } = await open("healthy-install", "linux")
    runner.on("wl-copy").missing()
    runner.on("xclip -selection clipboard").returns("")
    press(app, "j", "y")
    await flush()
    assert.deepEqual(
      runner.stdin.filter((written) => written.line === "xclip -selection clipboard"),
      [{ line: "xclip -selection clipboard", text: "solo-io" }],
    )
    assert.equal(helpLine(app), "Copied solo-io.")
  })

  for (const { platform, commands } of [
    { platform: "darwin", commands: ["pbcopy"] },
    { platform: "linux", commands: ["wl-copy", "xclip -selection clipboard"] },
  ]) {
    test(`nothing on ${platform} without a clipboard command, and says copying is not available`, async () => {
      const { app, runner } = await open("healthy-install", platform)
      for (const command of commands) {
        runner.on(command).missing()
      }
      press(app, "j", "y")
      await flush()
      assert.equal(helpLine(app), "Copying is not available: no clipboard command is on the PATH.")
    })
  }

  test("nothing on another platform, and says copying is not available", async () => {
    const { app, runner } = await open("healthy-install", "win32")
    press(app, "j", "y")
    await flush()
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Copying is not available: no clipboard command is on the PATH.")
  })

  test("and says so when the clipboard command fails", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").fails("pbcopy: it broke\n", 1)
    press(app, "j", "y")
    await flush()
    assert.equal(helpLine(app), "Couldn't copy: pbcopy exited with 1.")
  })

  test("nothing while a root is selected, and says so", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "y")
    await flush()
    assert.deepEqual(runner.started.filter((line) => line === "pbcopy"), [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("the highlighted field's value while the details pane has the focus", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "j", "tab", "j", "j", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "https://solo-io-ui.default.educates.test" }])
    assert.equal(helpLine(app), "Copied URL.")

    press(app, "j", "j", "y")
    await flush()
    assert.equal(runner.stdin[1]?.text.split("\n")[0], "lab-a01-llm-consumption", "a list is copied a line a name")
    assert.equal(runner.stdin[1]?.text.split("\n").length, 11)
  })

  test("nothing for a field without a value, and says so", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "j", "tab", "j", "y")
    await flush()
    assert.deepEqual(runner.stdin, [])
    assert.equal(helpLine(app), "Nothing to copy here.")
  })

  test("the selected node's name while the details pane has the focus on its YAML", async () => {
    const { app, runner } = await open("healthy-install", "darwin")
    runner.on("pbcopy").returns("")
    press(app, "j", "4", "tab", "y")
    await flush()
    assert.deepEqual(runner.stdin, [{ line: "pbcopy", text: "solo-io" }])
  })
})
