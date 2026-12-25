import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type Scenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** 16:56:25 on the day the session was recorded, in the local time zone the stream shows. */
const RECORDED = new Date(2026, 11, 19, 16, 56, 25).getTime()

/** The recorded session's entries, at the time the mocked clock gives them. */
const SESSION = [
  "16:56:25  WorkshopSession solo-io-w05-7ctf  created",
  "16:56:25  WorkshopSession solo-io-w05-7ctf  phase – → Allocating",
  "16:56:25  WorkshopSession solo-io-w05-7ctf  phase Allocating → Allocated",
  "16:56:25  WorkshopAllocation solo-io-w05-7ctf  created",
  "16:56:25  WorkshopAllocation solo-io-w05-7ctf  phase – → Pending",
  "16:56:25  WorkshopAllocation solo-io-w05-7ctf  phase Pending → Allocated",
  "16:56:25  WorkshopSession solo-io-w05-7ctf  deleted",
  "16:56:25  WorkshopAllocation solo-io-w05-7ctf  deleted",
]

const SUMMARY = "16:56:25  Context kind-educates  1 portal · 11 environments · 0 sessions · 11 workshops"

/**
 * Runs the whole app on `session-lifecycle` and a mocked clock, with the recording released, on a
 * screen tall enough for the stream to show every entry.
 */
async function open(size = { columns: 160, rows: 50 }, release = true) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: RECORDED })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "session-lifecycle")
  const store = createStore(scenario.context)
  let quits = 0
  let app: TestApp | undefined
  /** Whether a store change draws a frame at once, as a key pressed after it needs. */
  let settling = true
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    platform: "darwin",
    quit: () => quits++,
    redraw: () => {
      app?.frame.redraw()
      if (settling) {
        app?.settle()
      }
    },
  })
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  if (release) {
    scenario.release()
  }
  /** Runs `changes` with a frame drawn only when the screen is next read: for thousands of entries. */
  const quietly = (changes: () => void) => {
    settling = false
    changes()
    settling = true
  }
  return { app, runner, scenario, store, quits: () => quits, quietly }
}

/**
 * Prints a recorded object again with a new resource version and the phase `phase`: an Educates
 * resource's under `status.educates`, an installer resource's under `status`.
 */
function changePhase(scenario: Scenario, watch: string, name: string, phase: string) {
  const found = scenario.documents.findLast(
    (document) => document.watch === watch && document.value.object.metadata.name === name,
  )
  assert.ok(found, `${watch} recorded ${name}`)
  const object = found.value.object
  const status = object.status ?? {}
  const educates = status.educates
  scenario.print(watch, {
    type: "MODIFIED",
    object: {
      ...object,
      metadata: { ...object.metadata, resourceVersion: `${name}-${phase}` },
      status: educates ? { ...status, educates: { ...educates, phase } } : { ...status, phase },
    },
  })
}

/** The help line, the screen's last row. */
function helpLine(app: TestApp) {
  return app.screen().at(-1)?.trim() ?? ""
}

/** The stream pane's title, from its top border. */
function title(app: TestApp) {
  const top = app.find("Activity")
  assert.ok(top, "the stream pane is drawn")
  return (app.screen()[top.y] ?? "").slice(top.x).replace(/\s*─*╮?$/, "")
}

/** The stream pane's rows, inside its border and without its scroll bar, empty ones left out. */
function stream(app: TestApp) {
  const screen = app.screen()
  const top = app.find("Activity")?.y
  assert.ok(top !== undefined, "the stream pane is drawn")
  const bottom = screen.findIndex((line, row) => row > top && line.startsWith("╰"))
  return screen
    .slice(top + 1, bottom)
    .map((line) =>
      line
        .slice(1)
        .replace(/│$/, "")
        .replace(/┃?\s*$/, "")
        .trim(),
    )
    .filter((line) => line !== "")
}

/**
 * The most frames the filter may take to test the stream: at the slowest it tests one batch of
 * 1,024 entries a frame, so a full stream of 10,000 takes ten.
 */
const SCAN_FRAMES = 100

/**
 * Draws what changed, then the frames the filter asks for while it tests the stream a few
 * milliseconds a frame, as a terminal would, until it has tested every entry.
 */
function scanned(app: TestApp) {
  app.settle()
  for (let frames = 0; app.frame.animating; frames++) {
    assert.ok(frames < SCAN_FRAMES, `the filter tests every entry in ${SCAN_FRAMES} frames`)
    app.advance(1000 / 60)
  }
}

describe("the stream's filter", () => {
  afterEach(() => mock.timers.reset())

  test("/ opens a filter input in the stream pane, and typing narrows the stream to the entries that match", async () => {
    const { app } = await open()
    app.press("/")
    assert.equal(app.focused(), "stream-filter/field")
    app.type("allocation")
    assert.deepEqual(stream(app), [...SESSION.filter((line) => line.includes("WorkshopAllocation")), "/ allocation"])
  })

  test("highlights what matches in each entry it keeps, in the time too, in the theme's match colours", async () => {
    const { app } = await open()
    app.press("/")
    app.type("allocat")
    const row = app.find("WorkshopAllocation solo-io-w05-7ctf  phase Pending → Allocated")
    assert.ok(row)
    /** Whether the cell `offset` columns into the row is drawn as a match: black on yellow. */
    const highlighted = (offset: number) => {
      const cell = app.cell(row.x + offset, row.y)
      return cell.fg === 0 && cell.bg === 3
    }
    const shown = "WorkshopAllocation solo-io-w05-7ctf  phase Pending → Allocated"
    const marks = [...shown].map((_, offset) => (highlighted(offset) ? "^" : " ")).join("")
    assert.equal(marks.trimEnd(), "        ^^^^^^^                                      ^^^^^^^")
    // A session's phase change matches too, where it says Allocating, and its kind doesn't.
    const session = app.find("WorkshopSession solo-io-w05-7ctf  phase Allocating → Allocated")
    assert.ok(session)
    assert.equal(app.cell(session.x + 43, session.y).bg, 3)
    assert.notEqual(app.cell(session.x, session.y).bg, 3)

    app.press("escape")
    app.press("/")
    app.type("16:56")
    const time = app.find("16:56:25  WorkshopSession solo-io-w05-7ctf  created")
    assert.ok(time)
    assert.deepEqual(
      [0, 4, 5].map((offset) => app.cell(time.x + offset, time.y).bg),
      [3, 3, "default"],
      "the time's match is highlighted",
    )
  })
  test("Enter keeps the filter and gives the focus back where it was, and the title shows the filter's text", async () => {
    const { app } = await open()
    const allocations = SESSION.filter((line) => line.includes("WorkshopAllocation"))
    assert.equal(app.focused(), "tree/content")
    assert.equal(title(app), "Activity")
    app.press("/")
    app.type("allocation")
    assert.equal(title(app), 'Activity · filter "allocation"')
    app.press("enter")
    assert.equal(app.focused(), "tree/content")
    assert.deepEqual(stream(app), allocations, "the input is closed")
    assert.equal(title(app), 'Activity · filter "allocation"')

    // From the stream, the focus goes back to it; / opens the kept text for editing.
    app.press("tab")
    app.press("tab")
    assert.equal(app.focused(), "stream/viewport")
    app.press("/")
    assert.deepEqual(stream(app), [...allocations, "/ allocation"])
    app.press("backspace")
    app.press("backspace")
    app.press("enter")
    assert.equal(app.focused(), "stream/viewport")
    assert.equal(title(app), 'Activity · filter "allocati"')
  })
  test("Esc clears the filter and gives the focus back, and clears a kept filter from its input too", async () => {
    const { app } = await open()
    app.press("/")
    app.type("allocation")
    app.press("escape")
    assert.equal(app.focused(), "tree/content")
    assert.equal(title(app), "Activity")
    assert.deepEqual(stream(app), [SUMMARY, ...SESSION])

    app.press("/")
    app.type("deleted")
    app.press("enter")
    assert.equal(stream(app).length, 2)
    app.press("/")
    app.press("escape")
    assert.equal(title(app), "Activity")
    assert.deepEqual(stream(app), [SUMMARY, ...SESSION])
  })
  test("stays open with its text when Tab moves the focus on, and / gives it the focus back", async () => {
    const { app } = await open()
    app.press("/")
    app.type("deleted")
    app.press("tab")
    assert.notEqual(app.focused(), "stream-filter/field")
    assert.deepEqual(stream(app), [SESSION[6], SESSION[7], "/ deleted"])
    app.press("/")
    assert.equal(app.focused(), "stream-filter/field")
    assert.equal(title(app), 'Activity · filter "deleted"')
    app.press("enter")
    assert.equal(app.focused(), "tree/content")
    assert.deepEqual(stream(app), [SESSION[6], SESSION[7]])
  })

  test("left open without the focus, doesn't take it back when a hidden stream shows again", async () => {
    const { app } = await open()
    app.press("/")
    app.type("deleted")
    app.press("tab")
    const focused = app.focused()
    assert.notEqual(focused, "stream-filter/field")
    app.press("a")
    assert.equal(app.find("Activity"), null)
    app.press("a")
    assert.equal(app.focused(), focused)
    assert.equal(title(app), 'Activity · filter "deleted"')
    assert.deepEqual(stream(app).slice(0, 2), [SESSION[6], SESSION[7]])
  })

  test("takes every key typed into it as text, none of them reaching the app's keys", async () => {
    const { app, runner, quits } = await open()
    const started = runner.started.length
    app.press("/")
    const typed = "qcamfyo?1234/hjkl"
    for (const key of typed) {
      app.press(key)
    }
    app.press("space")
    assert.equal(title(app), `Activity · filter "${typed} "`)
    assert.equal(app.focused(), "stream-filter/field")
    assert.equal(quits(), 0, "q doesn't quit")
    assert.equal(app.find("Contexts"), null, "c opens no picker")
    assert.equal(app.find("Keys"), null, "? opens no help")
    assert.equal(app.find("Explorer")?.y, 1, "a and m leave the stream pane where it is")
    assert.deepEqual(runner.started.slice(started), [], "o and y run nothing")
    assert.deepEqual(stream(app), ["No entries match.", `/ ${typed}`])
  })
  test("keeps showing only the entries that match as the oldest are dropped", async (t) => {
    const { app, scenario, store, quietly } = await open()
    // The filter finds its few milliseconds a frame always spent, as on a loaded machine: it tests
    // one batch of entries a frame.
    let now = 0
    t.mock.method(performance, "now", () => (now += 1000))
    const session = scenario.documents.find((document) => document.watch === "watch.workshopsessions")?.value
    assert.ok(session)
    /** Prints sessions `from` to `to`, every hundredth named so that the filter keeps it. */
    const create = (from: number, to: number) => {
      for (let at = from; at < to; at++) {
        const name = `solo-io-w05-${at % 100 === 0 ? "keep" : "drop"}${String(at).padStart(5, "0")}`
        scenario.print("watch.workshopsessions", {
          type: "ADDED",
          object: { ...session.object, metadata: { ...session.object.metadata, name } },
        })
      }
    }
    app.press("/")
    app.type("keep")
    app.press("enter")
    quietly(() => create(0, 9900))
    scanned(app)
    assert.equal(stream(app).at(-1), "16:56:25  WorkshopSession solo-io-w05-keep09800  created")
    // The summary line, the eight recorded entries and 10,100 sessions: the oldest 109 are dropped.
    quietly(() => create(9900, 10_100))
    assert.equal(store.stream()[0]?.seq, 109)
    scanned(app)
    const shown = stream(app)
    assert.deepEqual(shown.slice(-3), [
      "16:56:25  WorkshopSession solo-io-w05-keep09800  created",
      "16:56:25  WorkshopSession solo-io-w05-keep09900  created",
      "16:56:25  WorkshopSession solo-io-w05-keep10000  created",
    ])
    assert.ok(
      shown.every((line) => line.includes("keep")),
      "every row matches",
    )
  })

  test("the help line names only the filter's keys while the input has the focus", async () => {
    const { app } = await open()
    app.press("/")
    assert.equal(helpLine(app), "enter keep filter · escape clear filter")
    app.press("enter")
    assert.match(helpLine(app), /^↑↓ move · enter expand · /)
  })
})

describe("the stream's filter and follow keys", () => {
  afterEach(() => mock.timers.reset())

  test("/ shows a hidden stream to type the filter in", async () => {
    const { app } = await open()
    app.press("a")
    assert.equal(app.find("Activity"), null)
    app.press("/")
    assert.equal(app.focused(), "stream-filter/field")
    app.type("deleted")
    assert.deepEqual(stream(app), [SESSION[6], SESSION[7], "/ deleted"])
  })

  test("are listed in the help line and, with the filter's own keys, in the full help", async () => {
    const { app } = await open({ columns: 300, rows: 50 })
    assert.ok(!helpLine(app).includes("filter"), `the tree has the focus: ${helpLine(app)}`)
    app.press("tab")
    app.press("tab")
    assert.match(helpLine(app), /^↑↓ scroll · w wrap · \/ filter · f follow · m maximize · a hide · /)
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["/ filter stream", "f follow node", "enter keep filter", "escape clear filter"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the full help lists "${row}"`,
      )
    }
  })
})

describe("the stream's follow", () => {
  afterEach(() => mock.timers.reset())

  const W01 = "16:56:25  WorkshopEnvironment solo-io-w01  phase Running → Failed"
  const W05 = "16:56:25  WorkshopEnvironment solo-io-w05  phase Running → Failed"

  test("f follows the selected node, keeping its entries and those below it, and moves with the selection", async () => {
    const { app, scenario } = await open()
    changePhase(scenario, "watch.workshopenvironments", "solo-io-w01", "Failed")
    changePhase(scenario, "watch.workshopenvironments", "solo-io-w05", "Failed")
    // The portal, then its first environment.
    app.press("down")
    app.press("down")
    app.press("f")
    assert.equal(title(app), "Activity · following WorkshopEnvironment solo-io-w01")
    assert.deepEqual(stream(app), [W01])

    for (const _ of ["w02", "w03", "w04"]) {
      app.press("down")
    }
    assert.equal(title(app), "Activity · following WorkshopEnvironment solo-io-w04")
    assert.deepEqual(stream(app), ["No entries match."])
    app.press("down")
    assert.equal(title(app), "Activity · following WorkshopEnvironment solo-io-w05")
    assert.deepEqual(stream(app), [...SESSION, W05])

    // Up to the portal, then the Portals root: each keeps what is below it.
    for (const _ of ["w04", "w03", "w02", "w01", "solo-io"]) {
      app.press("up")
    }
    assert.equal(title(app), "Activity · following TrainingPortal solo-io")
    assert.deepEqual(stream(app), [...SESSION, W01, W05])
    app.press("up")
    assert.equal(title(app), "Activity · following Portals")
    assert.deepEqual(stream(app), [...SESSION, W01, W05])

    app.press("f")
    assert.equal(title(app), "Activity")
    assert.deepEqual(stream(app), [SUMMARY, ...SESSION, W01, W05])
  })
  test("following the health strip keeps the installer entries and the Events attributed to it", async () => {
    const { app, scenario } = await open()
    changePhase(scenario, "watch.workshopenvironments", "solo-io-w01", "Failed")
    changePhase(scenario, "watch.lookupservices", "cluster", "Installing")
    const recorded = scenario.documents.find((document) => document.watch === "watch.warning-events")?.value
    assert.ok(recorded)
    // The recorded Event, about a pod in educates, at a local time.
    const namespace = "educates"
    scenario.print("watch.warning-events", {
      type: "ADDED",
      object: {
        ...recorded.object,
        metadata: { ...recorded.object.metadata, name: "manager.1", namespace, resourceVersion: "manager.1-1" },
        involvedObject: { apiVersion: "v1", kind: "Pod", name: "session-manager-6f7c9d-q8x2l", namespace },
        reason: "BackOff",
        message: "Back-off restarting failed container",
        lastTimestamp: new Date(2026, 11, 19, 16, 58, 23).toISOString(),
      },
    })
    app.press("shift+tab")
    assert.equal(app.focused(), "strip/content")
    app.press("f")
    assert.equal(title(app), "Activity · following Health")
    assert.deepEqual(stream(app), [
      "16:56:25  LookupService cluster  phase Ready → Installing",
      "16:58:23  Pod session-manager-6f7c9d-q8x2l  BackOff: Back-off restarting failed container",
    ])
  })

  test("combines with the filter, and the title names both", async () => {
    const { app, scenario } = await open()
    changePhase(scenario, "watch.workshopenvironments", "solo-io-w05", "Failed")
    for (const key of ["down", "down", "down", "down", "down", "down", "f", "/"]) {
      app.press(key)
    }
    app.type("allocat")
    app.press("enter")
    assert.equal(title(app), 'Activity · filter "allocat" · following WorkshopEnvironment solo-io-w05')
    assert.deepEqual(
      stream(app),
      SESSION.filter((line) => line.includes("Allocat")),
    )
    // Following another node keeps the filter.
    app.press("up")
    assert.equal(title(app), 'Activity · filter "allocat" · following WorkshopEnvironment solo-io-w04')
    assert.deepEqual(stream(app), ["No entries match."])
  })

  test("follows the selection to its parent when the followed node goes", async () => {
    const { app, scenario } = await open(undefined, false)
    scenario.releaseThrough((document) => document.value.object.status?.educates?.phase === "Allocated")
    // The session, under its environment, which opens with l.
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down", "f"]) {
      app.press(key)
    }
    assert.equal(title(app), "Activity · following WorkshopSession solo-io-w05-7ctf")
    scenario.release()
    assert.equal(title(app), "Activity · following WorkshopEnvironment solo-io-w05")
    assert.deepEqual(stream(app), SESSION)
  })
})
