import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeRunner } from "../runner/fake-runner.ts"
import { flush, playScenario, type RecordedDocument, type Scenario } from "../runner/scenario.ts"
import { startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** Runs the whole app on a recorded scenario, up to the end of the first lists, wide enough for whole rows. */
async function open(name: string, size = { columns: 180, rows: 30 }) {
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
  const before = app.screen()
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, scenario, before }
}

/** The explorer's rows, inside its border, which ends at the corner on its top row. */
function rows(app: TestApp) {
  const screen = app.screen()
  const border = (screen[1] ?? "").indexOf("╮")
  return screen.map((line) => line.slice(1, border).trimEnd()).filter((_, y) => y >= 2)
}

/** The tree row the highlight is on, trimmed, or null. */
function highlighted(app: TestApp) {
  const tree = rows(app)
  for (let y = 2; y < tree.length + 2; y++) {
    if (app.cell(1, y).inverse) {
      return tree[y - 2]?.trim() ?? ""
    }
  }
  return null
}

/** Whether a row of the tree starts with `text`, after its indent. */
function shows(app: TestApp, text: string) {
  return rows(app).some((row) => row.trim().startsWith(text))
}

function first(scenario: Scenario, watch: string): RecordedDocument {
  const document = scenario.documents.find((candidate) => candidate.watch === watch)
  assert.ok(document, `the recording has a document of ${watch}`)
  return document
}

/** The first recorded document of a watch, renamed and given another type and phase. */
function madeFrom(scenario: Scenario, watch: string, changes: { name?: string; type?: string; phase?: string }) {
  const { value } = first(scenario, watch)
  return {
    type: changes.type ?? "ADDED",
    object: {
      ...value.object,
      metadata: { ...value.object.metadata, name: changes.name ?? value.object.metadata.name, resourceVersion: "1" },
      status: changes.phase ? { educates: { ...value.object.status?.educates, phase: changes.phase } } : value.object.status,
    },
  }
}

describe("the Portals tree", () => {
  test("redraws as the store changes, with no key pressed", async () => {
    const { app, before } = await open("healthy-install")
    assert.ok(!before.some((line) => line.includes("solo-io")), "nothing is listed before the lists end")
    assert.ok(shows(app, "▾ solo-io"))
  })

  test("starts with the Portals root and its portals expanded and the environments collapsed", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    const tree = rows(app)
    assert.match(tree[0] ?? "", /^▾ Portals$/)
    assert.match(tree[1] ?? "", /^ {2}▾ solo-io\b/)
    assert.match(tree[2] ?? "", /^ {6}solo-io-w01\b/, "an environment without sessions has no marker")
    assert.match(tree[6] ?? "", /^ {4}▸ solo-io-w05\b/)
    assert.match(tree[7] ?? "", /^ {6}solo-io-w06\b/, "the session is folded away")
    assert.match(tree[12] ?? "", /^ {6}solo-io-w11\b/)
  })

  test("shows a portal's environments, and an environment's sessions against its capacity and its workshop", async () => {
    const { app, scenario } = await open("session-lifecycle")
    assert.ok(shows(app, "▾ solo-io  11 environments"))
    assert.ok(shows(app, "solo-io-w01  0 of 5  lab-a01-llm-consumption"))

    scenario.releaseThrough((document) => document.value.object.status?.educates?.phase === "Allocated")
    assert.ok(shows(app, "▸ solo-io-w05  1 allocated of 2  lab-a01-kagent-getting-started"))

    for (const [name, phase] of [
      ["solo-io-w05-a", "Available"],
      ["solo-io-w05-b", "Allocating"],
    ]) {
      scenario.print("watch.workshopsessions", madeFrom(scenario, "watch.workshopsessions", { name, phase }))
    }
    assert.ok(shows(app, "▸ solo-io-w05  1 allocated · 1 available · 1 starting of 2  lab-a"))
  })

  test("cuts a row that doesn't fit the tree pane with an ellipsis", async () => {
    const { app } = await open("healthy-install", { columns: 100, rows: 30 })
    const row = rows(app).find((line) => line.trim().startsWith("solo-io-w11 "))
    // The pane is 40 of the screen's 100 columns, 38 inside its border.
    assert.equal(row, "      solo-io-w11  0 of 2  lab-c02-de…")
  })

  test("colours each name by its phase group", async () => {
    const { app, scenario } = await open("session-lifecycle")
    const groups: [string, string][] = [
      ["solo-io-w05-ready", "Allocated"],
      ["solo-io-w05-progress", "Allocating"],
      ["solo-io-w05-idle", "Available"],
      ["solo-io-w05-stopping", "Stopping"],
      ["solo-io-w05-failed", "Failed"],
      ["solo-io-w05-unknown", "Unknown"],
    ]
    for (const [name, phase] of groups) {
      scenario.print("watch.workshopsessions", madeFrom(scenario, "watch.workshopsessions", { name, phase }))
    }
    scenario.print(
      "watch.workshopenvironments",
      madeFrom(scenario, "watch.workshopenvironments", { name: "solo-io-w00", phase: "Pending" }),
    )
    // Down to solo-io-w05, open it, and back to the top, so that no coloured row is highlighted.
    for (const key of ["down", "down", "down", "down", "down", "down", "down", "enter"]) {
      app.press(key)
    }
    app.press("home")

    const colour = (name: string) => {
      const at = app.find(`${name} `) ?? app.find(name)
      assert.ok(at, `${name} is drawn`)
      const cell = app.cell(at.x, at.y)
      return cell.dim ? "dim" : cell.fg
    }
    assert.equal(colour("solo-io-w01"), 2, "Running is ready")
    assert.equal(colour("solo-io-w00"), 3, "Pending is progressing")
    assert.equal(colour("solo-io-w05-ready"), 2)
    assert.equal(colour("solo-io-w05-progress"), 3)
    assert.equal(colour("solo-io-w05-idle"), 4)
    assert.equal(colour("solo-io-w05-stopping"), 6)
    assert.equal(colour("solo-io-w05-failed"), 1)
    assert.equal(colour("solo-io-w05-unknown"), "dim")
    const portal = app.find("solo-io ")
    assert.ok(portal)
    assert.equal(app.cell(portal.x, portal.y).fg, 2, "a Running portal is ready")
    assert.ok(app.cell(portal.x + "solo-io  ".length, portal.y).dim, "what follows a name is muted")
  })

  test("moves with the up and down arrows, and j, k, h and l do nothing", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    assert.equal(highlighted(app), "▾ Portals")
    app.press("down")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /)
    app.press("down")
    assert.match(highlighted(app) ?? "", /^solo-io-w01 /)
    app.press("up")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /)

    app.press("j")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /, "j doesn't move down")
    app.press("k")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /, "k doesn't move up")
    app.press("h")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /, "h doesn't collapse the portal")
    assert.ok(shows(app, "solo-io-w01"))
    for (const _ of ["w01", "w02", "w03", "w04", "w05"]) {
      app.press("down")
    }
    assert.match(highlighted(app) ?? "", /^▸ solo-io-w05 /)
    app.press("l")
    assert.match(highlighted(app) ?? "", /^▸ solo-io-w05 /, "l doesn't expand the environment")
    assert.ok(!shows(app, "solo-io-w05-7ctf"))
  })

  test("expands a collapsed node and collapses an expanded one with Enter, and does nothing on a node without children", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    app.press("down")
    app.press("enter")
    assert.match(highlighted(app) ?? "", /^▸ solo-io /)
    assert.ok(!shows(app, "solo-io-w01"), "Enter collapses the portal")
    app.press("enter")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /)
    assert.ok(shows(app, "solo-io-w01"), "Enter expands it")

    app.press("down")
    const before = rows(app)
    app.press("enter")
    assert.deepEqual(rows(app), before, "Enter does nothing on an environment without sessions")
    assert.match(highlighted(app) ?? "", /^solo-io-w01 /)

    for (const _ of ["w02", "w03", "w04", "w05"]) {
      app.press("down")
    }
    app.press("enter")
    assert.ok(shows(app, "solo-io-w05-7ctf"), "Enter expands the environment")
    app.press("down")
    assert.equal(highlighted(app), "solo-io-w05-7ctf")
    const expanded = rows(app)
    app.press("enter")
    assert.deepEqual(rows(app), expanded, "Enter does nothing on a session")
    app.press("up")
    app.press("enter")
    assert.match(highlighted(app) ?? "", /^▸ solo-io-w05 /)
    assert.ok(!shows(app, "solo-io-w05-7ctf"), "Enter collapses the environment")
  })

  test("neither expands nor collapses with right and left, nor moves to a node's first child or its parent", async () => {
    const { app } = await open("healthy-install", { columns: 180, rows: 40 })
    app.press("down")
    app.press("left")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /, "left leaves the portal expanded")
    app.press("right")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /, "right doesn't move to its first child")
    app.press("down")
    app.press("left")
    assert.match(highlighted(app) ?? "", /^solo-io-w01 /, "left doesn't move to the parent")
    app.press("end")
    app.press("right")
    assert.equal(highlighted(app), "▸ Workshops", "right doesn't expand the Workshops root")
    assert.ok(!shows(app, "lab-a01-kagent-getting-started"))
  })

  test("selects a node on a click", async () => {
    const { app } = await open("healthy-install")
    const at = app.find("solo-io-w03")
    assert.ok(at)
    app.click(at.x + 2, at.y)
    assert.match(highlighted(app) ?? "", /^solo-io-w03 /)
    app.press("down")
    assert.match(highlighted(app) ?? "", /^solo-io-w04 /)
  })

  test("scrolls with the wheel, leaving the highlight where it is", async () => {
    const { app } = await open("healthy-install", { columns: 180, rows: 14 })
    assert.match(rows(app)[0] ?? "", /^▾ Portals/)
    app.wheel(10, 3, "down")
    assert.match(rows(app)[0] ?? "", /^ {6}solo-io-w02\b/)
    assert.equal(highlighted(app), null, "the highlighted root is scrolled out of view")
    app.press("down")
    assert.match(highlighted(app) ?? "", /^▾ solo-io /)
  })

  test("keeps expansion and selection through changes", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "up", "up"]) {
      app.press(key)
    }
    assert.match(highlighted(app) ?? "", /^solo-io-w03 /)
    assert.ok(shows(app, "solo-io-w05-7ctf"))

    scenario.releaseThrough((document) => document.value.object.status?.educates?.phase === "Allocated")
    scenario.print(
      "watch.workshopenvironments",
      madeFrom(scenario, "watch.workshopenvironments", { name: "solo-io-w00" }),
    )
    assert.match(highlighted(app) ?? "", /^solo-io-w03 /)
    assert.ok(shows(app, "solo-io-w05-7ctf"), "the environment stays expanded")
    assert.ok(shows(app, "solo-io-w00"))

    app.press("home")
    app.press("down")
    app.press("enter")
    scenario.print(
      "watch.workshopenvironments",
      madeFrom(scenario, "watch.workshopenvironments", { name: "solo-io-w12" }),
    )
    assert.match(highlighted(app) ?? "", /^▸ solo-io /)
    assert.ok(!shows(app, "solo-io-w12"), "the portal stays collapsed")
  })

  test("moves the selection to a deleted session's environment", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down"]) {
      app.press(key)
    }
    assert.equal(highlighted(app), "solo-io-w05-7ctf")

    scenario.release()
    assert.match(highlighted(app) ?? "", /^solo-io-w05 /)
    assert.ok(!shows(app, "solo-io-w05-7ctf"))
  })

  test("moves the selection to a deleted environment's portal, and a deleted portal's root", async () => {
    const { app, scenario } = await open("healthy-install")
    for (const key of ["down", "down", "down"]) {
      app.press(key)
    }
    assert.match(highlighted(app) ?? "", /^solo-io-w02 /)

    scenario.print(
      "watch.workshopenvironments",
      madeFrom(scenario, "watch.workshopenvironments", { name: "solo-io-w02", type: "DELETED" }),
    )
    assert.match(highlighted(app) ?? "", /^▾ solo-io /)

    scenario.print("watch.trainingportals", madeFrom(scenario, "watch.trainingportals", { type: "DELETED" }))
    assert.equal(highlighted(app), "Portals")
  })

  test("has a Workshops root below the Portals, collapsed at start, listing every workshop by name with its title", async () => {
    // Wide enough for the longest title: the tree pane is 88 of the screen's 220 columns.
    const { app } = await open("healthy-install", { columns: 220, rows: 60 })
    assert.match(rows(app)[12] ?? "", /^ {6}solo-io-w11\b/)
    assert.equal(rows(app)[13], "▸ Workshops")
    assert.equal(rows(app)[14], "")

    app.press("end")
    assert.equal(highlighted(app), "▸ Workshops")
    app.press("enter")
    assert.deepEqual(rows(app).slice(13, 26), [
      "▾ Workshops",
      "    lab-a01-kagent-getting-started  Getting Started with kagent",
      "    lab-a01-llm-consumption  Program agentgateway for LLM Consumption",
      "    lab-a02-operations-agent  Operate the Cluster with an Agent",
      "    lab-a03-agent-skills  Build AI Agents with Agent Skills",
      "    lab-a04-llm-guardrails  Apply LLM Guardrails with agentgateway",
      "    lab-b01-federate-mcp  Federate MCP Servers with agentgateway",
      "    lab-b01-kmcp-servers  Build, Run and Deploy MCP Servers with kmcp",
      "    lab-b02-agent-mcp-tools  Give Agents Custom MCP Tools",
      "    lab-b03-mcp-oauth  Secure Your MCP Servers with OAuth",
      "    lab-c01-agents-over-a2a  Talk to Agents over A2A",
      "    lab-c02-delegate-from-a-coding-agent  Delegate to kagent from Your Coding Agent",
      "",
    ])
    const title = app.find("Getting Started with kagent")
    assert.ok(title)
    assert.ok(app.cell(title.x, title.y).dim, "a workshop's title is muted")
  })

  test("follows the workshops watch, and moves a deleted workshop's selection to the Workshops root", async () => {
    const { app, scenario } = await open("healthy-install", { columns: 180, rows: 60 })
    app.press("end")
    app.press("enter")
    app.press("down")
    assert.equal(highlighted(app), "lab-a01-kagent-getting-started  Getting Started with kagent")

    scenario.print("watch.workshops", madeFrom(scenario, "watch.workshops", { name: "intro" }))
    assert.equal(rows(app)[14]?.trim(), "intro  Getting Started with kagent")
    assert.equal(highlighted(app), "lab-a01-kagent-getting-started  Getting Started with kagent")

    scenario.print("watch.workshops", madeFrom(scenario, "watch.workshops", { type: "DELETED" }))
    assert.equal(highlighted(app), "▾ Workshops")
    assert.ok(!shows(app, "lab-a01-kagent-getting-started"))
  })

  test("shows an Environments without a portal group only while such an environment exists, open when it appears", async () => {
    const { app, scenario } = await open("throwaway-environments", { columns: 200, rows: 40 })
    assert.ok(!shows(app, "Environments without a portal"))
    assert.equal(rows(app)[13], "▸ Workshops")

    scenario.release()
    assert.deepEqual(rows(app).slice(12, 17), [
      "      solo-io-w11  0 of 2  lab-c02-delegate-from-a-coding-agent",
      "▾ Environments without a portal",
      "    educates-tui-fixture-failing  0 of –  educates-tui-missing-workshop",
      "    educates-tui-fixture-orphan  0 of –  lab-a01-llm-consumption",
      "▸ Workshops",
    ])
    const failing = app.find("educates-tui-fixture-failing")
    assert.ok(failing)
    assert.equal(app.cell(failing.x, failing.y).fg, 3, "a Pending environment is progressing")

    // An environment without a portal holds its sessions, as a portal's does. No recording has
    // one: this session is made from a portal's.
    const session = first(playScenario(createFakeRunner(), "session-lifecycle"), "watch.workshopsessions").value
    scenario.print("watch.workshopsessions", {
      type: "ADDED",
      object: {
        ...session.object,
        metadata: {
          ...session.object.metadata,
          name: "educates-tui-fixture-orphan-a1b2",
          labels: { "training.educates.dev/environment.name": "educates-tui-fixture-orphan" },
        },
      },
    })
    assert.equal(rows(app)[15], "  ▸ educates-tui-fixture-orphan  1 starting of –  lab-a01-llm-consumption")
  })

  test("moves a deleted environment's selection to the group, and the group's to the Portals root once it goes", async () => {
    const { app, scenario } = await open("failing-environment", { columns: 180, rows: 40 })
    assert.equal(rows(app)[13], "▾ Environments without a portal")
    const orphan = app.find("educates-tui-fixture-orphan")
    assert.ok(orphan)
    app.click(orphan.x + 2, orphan.y)
    assert.match(highlighted(app) ?? "", /^educates-tui-fixture-orphan /)

    scenario.releaseThrough((document) => document.value.type === "DELETED")
    assert.equal(highlighted(app), "▾ Environments without a portal")
    assert.ok(!shows(app, "educates-tui-fixture-orphan"))

    scenario.release()
    assert.ok(!shows(app, "Environments without a portal"))
    assert.equal(highlighted(app), "▾ Portals")
    assert.equal(rows(app)[13], "▸ Workshops")
  })

  test("lists the tree's keys in the full help, the arrows and Enter", async () => {
    const { app } = await open("healthy-install", { columns: 180, rows: 40 })
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["│ up move up", "│ down move down", "│ enter expand or collapse"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the help lists "${row}"`,
      )
    }
  })
})
