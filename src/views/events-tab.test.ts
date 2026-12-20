import assert from "node:assert/strict"
import { afterEach, describe, mock, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, recordedFailure, type Scenario, type WatchDocument } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** What kubectl's `get` names for the Warning Events of every namespace. */
const WARNINGS = ["events", "--all-namespaces", "--field-selector", "type=Warning"]
const WATCH = "watch.warning-events"
/** The palette colour of the default theme's warning role. */
const YELLOW = 3

/** A time of the day the session was recorded, in the local time zone the app shows, as kubectl prints it. */
function at(hours: number, minutes: number, seconds = 0) {
  return new Date(2026, 11, 19, hours, minutes, seconds).toISOString().replace(".000", "")
}

/** The recorded message of the pod Event of `session-lifecycle`. */
const PROBE = "Readiness probe errored and resulted in unknown state: rpc error: code = Canceled desc = context canceled"
const BACK_OFF = "Back-off restarting failed container registry in pod registry-5c8d"

/** The first recorded document of the pod Event of `session-lifecycle`, which hand-made Events start from. */
function recorded(scenario: Scenario) {
  const document = scenario.documents.find((candidate) => candidate.watch === WATCH)?.value
  assert.ok(document)
  return document
}

/** What a hand-made Event changes in the recorded one. */
interface Changes {
  name: string
  namespace: string
  about: { kind: string; name: string }
  reason?: string
  message?: string
  count?: number
  last: string
  resourceVersion?: string
}

/** An Event made from the recorded one. */
function warning(base: WatchDocument, changes: Changes, type = "ADDED"): WatchDocument {
  return {
    type,
    object: {
      ...base.object,
      metadata: {
        ...base.object.metadata,
        name: changes.name,
        namespace: changes.namespace,
        resourceVersion: changes.resourceVersion ?? `${changes.name}-1`,
      },
      involvedObject: { apiVersion: "v1", ...changes.about, namespace: changes.namespace },
      reason: changes.reason ?? base.object.reason,
      message: changes.message ?? base.object.message,
      count: changes.count ?? base.object.count,
      lastTimestamp: changes.last,
    },
  }
}

/** Two Events about the environment `solo-io-w05`'s registry pod, the second the newer. */
function registryEvents(base: WatchDocument) {
  const about = { kind: "Pod", name: "registry-5c8d" }
  return [
    warning(base, { name: "registry.1", namespace: "solo-io-w05", about, count: 5, last: at(16, 40) }),
    warning(base, {
      name: "registry.2",
      namespace: "solo-io-w05",
      about,
      reason: "BackOff",
      message: BACK_OFF,
      count: 3,
      last: at(16, 50, 12),
    }),
  ]
}

/**
 * Runs the whole app on `session-lifecycle` and a mocked clock, the Warning Events listed as
 * `launch` gives them, up to the session's creation. The Events' first list fails, as kubectl
 * does when it can't reach the server, when `listing` says so.
 */
async function open(
  launch: (base: WatchDocument) => WatchDocument[],
  size = { columns: 260, rows: 30 },
  listing: "returns" | "fails" = "returns",
) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 19, 16, 56, 25).getTime() })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, "session-lifecycle")
  const base = recorded(scenario)
  const items = launch(base).map((event) => event.object)
  const list = runner.on(scenario.line(["get", ...WARNINGS, "-o", "json"]))
  const lost = recordedFailure("failing-watch", "watch.trainingportals")
  if (listing === "fails") {
    list.fails(lost.stderr, lost.code)
  } else {
    list.returns(`${JSON.stringify({ items, kind: "List" })}\n`)
  }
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
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
  scenario.releaseThrough((document) => document === sessions[0])
  /** Lists the Events from now on. */
  const listed = () => list.returns(`${JSON.stringify({ items, kind: "List" })}\n`)
  return { app, scenario, base, listed }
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

/** The details pane's rows inside its border, with each run of spaces made one, down to the stream pane. */
function pane(app: TestApp) {
  const x = detailsColumn(app)
  const screen = app.screen()
  const bottom = screen.findIndex((line, row) => row > 1 && line.startsWith("╰"))
  return screen.slice(2, bottom).map((line) =>
    line
      .slice(x + 1)
      .replace(/│\s*$/, "")
      .replace(/\s+/g, " ")
      .trim(),
  )
}

/** The details pane's title, in its top border. */
function title(app: TestApp) {
  const top = (app.screen()[1] ?? "").slice(detailsColumn(app))
  return top.replace(/^╭─*\s*/, "").replace(/\s*─*╮$/, "")
}

/** The stream pane's rows, inside its border and without its scroll bar. */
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

/** A screen wide enough for a whole recorded message in the Events tab. */
const WIDE = { columns: 300, rows: 30 }

/** Selects the environment `solo-io-w05` in the tree, from the Portals root. */
const ENVIRONMENT = ["down", "down", "down", "down", "down", "down"]

describe("Warning Events in the stream", () => {
  afterEach(() => mock.timers.reset())

  test("come first at launch, at the time each last happened, then the summary line, then each count risen", async () => {
    const { app, scenario, base } = await open(registryEvents)
    assert.deepEqual(stream(app), [
      `16:40:00  Pod registry-5c8d  Unhealthy ×5: ${PROBE}`,
      `16:50:12  Pod registry-5c8d  BackOff ×3: ${BACK_OFF}`,
      "16:56:25  Context kind-educates  1 portal · 11 environments · 0 sessions · 11 workshops",
      "16:56:25  WorkshopSession solo-io-w05-7ctf  created",
    ])

    const [, backOff] = registryEvents(base)
    assert.ok(backOff)
    const object = { ...backOff.object, count: 4, lastTimestamp: at(16, 56, 40) }
    scenario.print(WATCH, { type: "MODIFIED", object: { ...object, metadata: { ...object.metadata, resourceVersion: "2" } } })
    assert.equal(stream(app).at(-1), `16:56:40  Pod registry-5c8d  BackOff ×4: ${BACK_OFF}`)

    const color = app.find("Pod registry-5c8d  BackOff ×4")
    assert.ok(color)
    assert.equal(app.cell(color.x, color.y).fg, YELLOW, "drawn in the warning colour")
    assert.equal(app.cell(color.x + 30, color.y).fg, YELLOW, "its text too")
  })

  test("leave out the recorded pod Event, which no node owns", async () => {
    const { app, scenario } = await open((base) => [base])
    scenario.release()
    assert.ok(!stream(app).some((line) => line.includes("kagent-lck5z")), stream(app).join("\n"))
  })
})

describe("the Events tab", () => {
  afterEach(() => mock.timers.reset())

  test("is there on portals, environments and sessions only", async () => {
    const { app } = await open(registryEvents)
    assert.equal(pane(app)[0], "1 Status", "the Portals root has only Status")
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML")
    press(app, "down", "down", "down", "down", "down")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML")
    press(app, "enter", "down")
    assert.equal(title(app), "WorkshopSession solo-io-w05-7ctf")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML")

    press(app, "end", "enter", "down")
    assert.match(title(app), /^Workshop /)
    assert.equal(pane(app)[0], "1 Status 4 YAML")
    app.press("2")
    assert.equal(pane(app)[0], "1 Status 4 YAML")
    assert.match(pane(app)[2] ?? "", /^Title /, "2 opens nothing on a workshop")

    app.press("shift+tab")
    assert.equal(title(app), "Health")
    assert.equal(pane(app)[0], "1 Status 4 YAML")
  })

  test("opens with 2 and lists the node's Events newest first, with their time, reason, object, message and count", async () => {
    const { app } = await open(registryEvents)
    press(app, ...ENVIRONMENT, "2")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    const events = app.find("Events")
    assert.ok(events)
    assert.ok(app.cell(events.x, events.y).underline, "the Events tab is drawn as open")
    assert.deepEqual(pane(app).slice(2, 5), [
      "Time Reason Object Message Count",
      `16:50:12 BackOff pod/registry-5c8d ${BACK_OFF} 3`,
      `16:40:00 Unhealthy pod/registry-5c8d ${PROBE} 5`,
    ])
  })

  test("opens with a click, and keeps up with the Events while it is shown", async () => {
    const { app, scenario, base } = await open(registryEvents, WIDE)
    press(app, ...ENVIRONMENT)
    const events = app.find("Events")
    assert.ok(events)
    app.click(events.x + 1, events.y)
    assert.match(pane(app)[3] ?? "", /^16:50:12 BackOff /)

    const about = { kind: "Pod", name: "solo-io-w05-registry-0" }
    const failed = "MountVolume.SetUp failed for volume \"data\""
    scenario.print(
      WATCH,
      warning(base, { name: "registry.3", namespace: "solo-io-w05", about, reason: "FailedMount", message: failed, count: 1, last: at(16, 56, 30) }),
    )
    assert.deepEqual(pane(app).slice(3, 6), [
      `16:56:30 FailedMount pod/solo-io-w05-registry-0 ${failed} 1`,
      `16:50:12 BackOff pod/registry-5c8d ${BACK_OFF} 3`,
      `16:40:00 Unhealthy pod/registry-5c8d ${PROBE} 5`,
    ])
  })

  test("lists a session's own Events, and says when a node has none", async () => {
    const { app, scenario, base } = await open(registryEvents, WIDE)
    press(app, ...ENVIRONMENT, "enter", "down", "2")
    assert.equal(title(app), "WorkshopSession solo-io-w05-7ctf")
    assert.deepEqual(pane(app).slice(2, 4), ["Time Reason Object Message Count", "No Warning Events."])

    const pod = { kind: "Pod", name: "solo-io-w05-7ctf-f4945b647-f7qtv" }
    scenario.print(WATCH, warning(base, { name: "workshop.1", namespace: "solo-io-w05", about: pod, count: 1, last: at(16, 56, 31) }))
    assert.deepEqual(pane(app).slice(2, 5), [
      "Time Reason Object Message Count",
      `16:56:31 Unhealthy pod/solo-io-w05-7ctf-f4945b647-f7qtv ${PROBE} 1`,
      "",
    ])
  })

  test("says why on its last row while the Event watch is retrying", async () => {
    const { app, listed } = await open(registryEvents, WIDE, "fails")
    press(app, ...ENVIRONMENT, "2")
    const refused = "! The connection to the server 127.0.0.1:1 was refused - did you specify the right host or port?"
    assert.equal(pane(app)[2], "Time Reason Object Message Count")
    assert.ok(!pane(app).includes("No Warning Events."), "the tab doesn't know of none")
    assert.equal(pane(app).at(-1), refused)

    listed()
    mock.timers.tick(1000)
    await flush()
    assert.ok(!pane(app).includes(refused), "the error is gone")
    assert.match(pane(app)[3] ?? "", /^16:50:12 BackOff /)
  })

  test("takes the focus with Tab, moves its highlight with the arrows, j and k doing nothing, and names its keys", async () => {
    const { app } = await open(registryEvents, { columns: 260, rows: 30 })
    press(app, ...ENVIRONMENT, "2")
    const help = () => app.screen()[29]?.trim() ?? ""
    const highlighted = () => {
      const x = detailsColumn(app) + 2
      return pane(app).filter((_, row) => app.cell(x, row + 2).inverse)
    }
    assert.ok(help().startsWith("up move up"), help())

    app.press("tab")
    assert.ok(help().startsWith("up previous event · down next event · left previous tab · right next tab · ? help"), help())
    assert.ok(help().includes("1-4 tabs"), help())
    assert.match(highlighted()[0] ?? "", /^16:50:12 BackOff /)
    app.press("down")
    assert.match(highlighted()[0] ?? "", /^16:40:00 Unhealthy /)
    app.press("up")
    assert.match(highlighted()[0] ?? "", /^16:50:12 BackOff /)
    app.press("j")
    assert.match(highlighted()[0] ?? "", /^16:50:12 BackOff /, "j doesn't move it")
    app.press("down")
    app.press("k")
    assert.match(highlighted()[0] ?? "", /^16:40:00 Unhealthy /, "k doesn't move it")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05", "the keys leave the tree where it is")

    app.press("shift+tab")
    assert.ok(help().startsWith("up move up"), help())
  })

  test("lists 2 and its keys in the full help", async () => {
    const { app } = await open(registryEvents)
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["2 Events tab", "up previous event", "down next event"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the full help lists "${row}"`,
      )
    }
  })
})
