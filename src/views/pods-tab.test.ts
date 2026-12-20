import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import { flush, notInstalled, playScenario, recordedFailure, type Scenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** Runs the whole app on a recorded scenario, up to the end of the first lists. */
async function open(name: string, size = { columns: 140, rows: 30 }) {
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  const store = createStore()
  let app: TestApp | undefined
  let quits = 0
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    quit: () => quits++,
    // runApp paints a redraw on the next turn, before the next key; the test app paints on a read.
    redraw: () => {
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, ...size })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, quits: () => quits }
}

/** The command lines of the list and the watch of what kubectl's `args` name after `get`. */
function listAndWatch(scenario: Scenario, ...args: string[]) {
  return [
    scenario.line(["get", ...args, "-o", "json"]),
    scenario.line(["get", ...args, "--watch", "--output-watch-events", "-o", "json"]),
  ]
}

/** The pod lists and watches running. */
function running(runner: FakeRunner) {
  return runner
    .running()
    .map((handle) => [handle.command, ...handle.args].join(" "))
    .filter((line) => line.includes(" get pods "))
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

/** The details pane's rows inside its border, with each run of spaces made one. */
function pane(app: TestApp) {
  const x = detailsColumn(app)
  return app
    .screen()
    .slice(2)
    .map((line) =>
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

describe("the Pods tab", () => {
  test("is there on portals, environments and sessions only", async () => {
    const { app, scenario } = await open("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    assert.equal(title(app), "Details")
    assert.equal(pane(app)[0], "1 Status", "the Portals root has no Pods tab")

    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML")

    press(app, "down", "down", "down", "down", "down")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML")

    press(app, "enter", "down")
    assert.equal(title(app), "WorkshopSession solo-io-w05-7ctf")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML")
  })

  test("is not there on a workshop, which has Status and YAML tabs only, and 3 opens nothing", async () => {
    const { app, runner } = await open("healthy-install")
    press(app, "end", "enter", "down")
    assert.equal(title(app), "Workshop lab-a01-kagent-getting-started")
    assert.equal(pane(app)[0], "1 Status 4 YAML")

    app.press("3")
    assert.equal(pane(app)[0], "1 Status 4 YAML")
    assert.match(pane(app)[2] ?? "", /^Title Getting Started with kagent$/)
    assert.ok(!runner.started.some((line) => line.includes(" get pods ")), "no pod is listed")
  })

  test("opens with 3 and watches a portal's namespace while it is open", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    const [list, watch] = listAndWatch(scenario, "pods", "-n", "solo-io-ui")
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io")
    assert.ok(!runner.started.includes(list ?? ""), "no pod is listed before the tab opens")

    app.press("3")
    const pods = app.find("Pods")
    assert.ok(pods)
    assert.ok(app.cell(pods.x, pods.y).underline, "the Pods tab is drawn as open")
    assert.ok(runner.started.includes(list ?? ""), "the portal's pods are listed")
    await flush()
    assert.ok(runner.started.includes(watch ?? ""), "then watched")
  })

  test("opens with a click, and 3 opens nothing on the Portals root", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    app.press("3")
    assert.equal(pane(app)[0], "1 Status")
    assert.ok(!runner.started.some((line) => line.includes(" get pods ")), "no pod is listed")

    press(app, "down", "down")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w01")
    const pods = app.find("Pods")
    assert.ok(pods)
    app.click(pods.x + 1, pods.y)
    assert.ok(app.cell(pods.x, pods.y).underline, "the Pods tab is drawn as open")
    await flush()
    for (const line of listAndWatch(scenario, "pods", "-n", "solo-io-w01")) {
      assert.ok(runner.started.includes(line), `the environment's namespace: ${line}`)
    }
  })

  test("watches a session's workshop pod by its label and the pods of its namespace", async () => {
    const { app, runner, scenario } = await open("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    press(app, "down", "down", "down", "down", "down", "down", "enter", "down", "3")
    assert.equal(title(app), "WorkshopSession solo-io-w05-7ctf")
    await flush()
    const workshop = listAndWatch(
      scenario,
      "pods",
      "-n",
      "solo-io-w05",
      "-l",
      "training.educates.dev/session.name=solo-io-w05-7ctf",
    )
    const own = listAndWatch(scenario, "pods", "-n", "solo-io-w05-7ctf")
    const pods = runner.started.filter((line) => line.includes(" get pods "))
    assert.deepEqual(pods.sort(), [...workshop, ...own].sort())
  })

  test("shows each pod's name, phase, readiness, restarts, age and waiting reason, live", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-19T16:58:26Z") })
    const { app, scenario } = await open("session-lifecycle", { columns: 160, rows: 30 })
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    press(app, "down", "down", "down", "down", "down", "down", "enter", "down", "3")
    await flush()
    assert.deepEqual(pane(app).slice(2, 4), ["Name Phase Ready Restarts Age Waiting", "No pods."])

    const workshop = "watch.pods.solo-io-w05.training.educates.dev_session.name_solo-io-w05-7ctf"
    const pods = scenario.documents.filter((document) => document.watch === workshop)
    scenario.releaseThrough((document) => document === pods[2])
    assert.deepEqual(pane(app).slice(2, 5), [
      "Name Phase Ready Restarts Age Waiting",
      "solo-io-w05-7ctf-f4945b647-f7qtv Pending 0/1 0 2m PodInitializing",
      "",
    ])

    scenario.releaseThrough((document) => document === pods[8])
    assert.equal(pane(app)[3], "solo-io-w05-7ctf-f4945b647-f7qtv Running 1/1 0 2m")
  })

  test("shows a listed pod's restarts and waiting reason, and drops a deleted pod", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-19T17:00:00Z") })
    const { app, scenario } = await open("healthy-install")
    press(app, "down", "3")
    await flush()
    assert.equal(pane(app)[3], "training-portal-997bdb7b4-cwnl7 Running 1/1 0 2d")

    const recorded = scenario.documents.find((document) => document.watch === "watch.pods.solo-io-ui")?.value
    assert.ok(recorded)
    const [container] = recorded.object.status?.containerStatuses as Record<string, unknown>[]
    const crashing = {
      ...recorded.object,
      status: {
        ...recorded.object.status,
        containerStatuses: [{ ...container, ready: false, restartCount: 3, state: { waiting: { reason: "CrashLoopBackOff" } } }],
      },
    }
    scenario.print("watch.pods.solo-io-ui", { type: "MODIFIED", object: crashing })
    assert.equal(pane(app)[3], "training-portal-997bdb7b4-cwnl7 Running 0/1 3 2d CrashLoopBackOff")

    scenario.print("watch.pods.solo-io-ui", { type: "DELETED", object: crashing })
    assert.equal(pane(app)[3], "No pods.")
  })

  test("stops its watches when the tab closes", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    press(app, "down", "3")
    await flush()
    const [, watch] = listAndWatch(scenario, "pods", "-n", "solo-io-ui")
    assert.ok(running(runner).includes(watch ?? ""), "the portal's pods are watched")

    app.press("1")
    assert.ok(runner.stopped.includes(watch ?? ""), "the watch is stopped")
    assert.deepEqual(running(runner), [])
  })

  test("stops its watches when the details pane goes with the context's Educates 4 install", async (t) => {
    // The sources look for an install again in 30 seconds, which the test doesn't wait for.
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { app, runner, scenario } = await open("healthy-install")
    press(app, "down", "3")
    await flush()
    assert.equal(running(runner).length, 1)

    const missing = notInstalled("educatesclusterconfigs.config.educates.dev")
    scenario.cue("watch.educatesclusterconfigs").fail(missing.stderr, missing.code)
    await flush()
    assert.ok(app.find("This context has no Educates 4 install."))
    assert.deepEqual(running(runner), [])
  })

  test("stops its watches when the selection moves, and watches the new node's", async () => {
    const { app, runner, scenario } = await open("healthy-install")
    press(app, "down", "3")
    await flush()
    const [, portal] = listAndWatch(scenario, "pods", "-n", "solo-io-ui")
    const [, environment] = listAndWatch(scenario, "pods", "-n", "solo-io-w01")

    app.press("down")
    await flush()
    assert.equal(title(app), "WorkshopEnvironment solo-io-w01")
    assert.ok(runner.stopped.includes(portal ?? ""), "the portal's watch is stopped")
    assert.deepEqual(running(runner), [environment])

    press(app, "up", "up")
    assert.equal(title(app), "Details")
    assert.ok(runner.stopped.includes(environment ?? ""), "the Portals root has no pods to watch")
    assert.deepEqual(running(runner), [])
  })

  test("stops a deleted session's watches when the selection moves to its environment", async () => {
    const { app, runner, scenario } = await open("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    press(app, "down", "down", "down", "down", "down", "down", "enter", "down", "3")
    await flush()
    assert.equal(running(runner).length, 2, "the session's two scopes are watched")

    scenario.releaseThrough((document) => document.value.type === "DELETED")
    await flush()
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    const [, workshop] = listAndWatch(
      scenario,
      "pods",
      "-n",
      "solo-io-w05",
      "-l",
      "training.educates.dev/session.name=solo-io-w05-7ctf",
    )
    const [, own] = listAndWatch(scenario, "pods", "-n", "solo-io-w05-7ctf")
    assert.ok(runner.stopped.includes(workshop ?? "") && runner.stopped.includes(own ?? ""))
    assert.deepEqual(running(runner), [listAndWatch(scenario, "pods", "-n", "solo-io-w05")[1]])
  })

  test("stops its watches when the app quits", async () => {
    const { app, runner, scenario, quits } = await open("healthy-install")
    press(app, "down", "3")
    await flush()
    app.press("q")
    assert.equal(quits(), 1)
    assert.ok(runner.stopped.includes(listAndWatch(scenario, "pods", "-n", "solo-io-ui")[1] ?? ""))
    assert.deepEqual(running(runner), [])
  })

  test("tries a failed pod list again after a backoff, and says why while it waits", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-19T17:00:00Z") })
    const { app, runner, scenario } = await open("healthy-install")
    const [list, watch] = listAndWatch(scenario, "pods", "-n", "solo-io-ui")
    const lost = recordedFailure("failing-watch", "list-before.trainingportals")
    runner.on(list ?? "").fails(lost.stderr, lost.code)
    press(app, "down", "3")
    await flush()
    const refused = "The connection to the server 127.0.0.1:1 was refused"
    assert.ok(
      pane(app).some((row) => row.includes(refused)),
      "the tab shows kubectl's error",
    )

    // The server is back by the next try.
    playScenario(runner, "healthy-install")
    t.mock.timers.tick(999)
    await flush()
    assert.equal(runner.started.filter((line) => line === list).length, 1, "no retry before a second")
    t.mock.timers.tick(1)
    await flush()
    assert.equal(runner.started.filter((line) => line === list).length, 2)
    assert.ok(running(runner).includes(watch ?? ""))
    assert.ok(!pane(app).some((row) => row.includes(refused)), "the error is gone")
    assert.match(pane(app)[3] ?? "", /^training-portal-997bdb7b4-cwnl7 Running/)
  })

  test("tries a failed pod list no more once the app quits", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const { app, runner, scenario } = await open("healthy-install")
    const [list] = listAndWatch(scenario, "pods", "-n", "solo-io-ui")
    const lost = recordedFailure("failing-watch", "list-before.trainingportals")
    runner.on(list ?? "").fails(lost.stderr, lost.code)
    press(app, "down", "3")
    await flush()
    app.press("q")
    t.mock.timers.tick(30_000)
    await flush()
    assert.equal(runner.started.filter((line) => line === list).length, 1)
  })

  test("takes the focus with Tab, moves its highlight with the arrows, j and k doing nothing, and names its keys", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-19T17:00:00Z") })
    const { app, scenario } = await open("healthy-install", { columns: 250, rows: 30 })
    press(app, "down", "3")
    await flush()
    const recorded = scenario.documents.find((document) => document.watch === "watch.pods.solo-io-ui")?.value
    assert.ok(recorded)
    const name = "training-portal-997bdb7b4-zx8wq"
    scenario.print("watch.pods.solo-io-ui", {
      type: "ADDED",
      object: { ...recorded.object, metadata: { ...recorded.object.metadata, name } },
    })
    const help = () => app.screen()[29]?.trim() ?? ""
    const highlighted = () => {
      const x = detailsColumn(app) + 2
      return pane(app).filter((_, row) => app.cell(x, row + 2).inverse)
    }
    assert.ok(help().startsWith("up move up"), help())

    app.press("tab")
    assert.ok(help().startsWith("up previous pod · down next pod · left previous tab · right next tab · ? help"), help())
    assert.ok(help().endsWith("1-4 tabs · c switch context · o open URL · y copy · a hide stream · m maximize stream · / filter stream · f follow node"), help())
    assert.deepEqual(highlighted(), ["training-portal-997bdb7b4-cwnl7 Running 1/1 0 2d"])
    app.press("down")
    assert.match(highlighted()[0] ?? "", /^training-portal-997bdb7b4-zx8wq /)
    app.press("up")
    assert.match(highlighted()[0] ?? "", /^training-portal-997bdb7b4-cwnl7 /)
    app.press("down")
    assert.match(highlighted()[0] ?? "", /^training-portal-997bdb7b4-zx8wq /)
    app.press("k")
    assert.match(highlighted()[0] ?? "", /^training-portal-997bdb7b4-zx8wq /, "k doesn't move it")
    app.press("up")
    app.press("j")
    assert.match(highlighted()[0] ?? "", /^training-portal-997bdb7b4-cwnl7 /, "j doesn't move it")
    assert.equal(title(app), "TrainingPortal solo-io", "the keys leave the tree where it is")

    app.press("shift+tab")
    assert.ok(help().startsWith("up move up"), help())
  })

  test("lists 3 and its keys in the full help", async () => {
    const { app } = await open("healthy-install")
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["3 Pods tab", "up previous pod", "down next pod"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the full help lists "${row}"`,
      )
    }
  })
})
