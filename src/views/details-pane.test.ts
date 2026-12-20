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
  return { app, runner, scenario }
}

/** The column of the details pane's left border: the second box on the explorer's top row. */
function detailsColumn(app: TestApp) {
  const top = app.screen()[1] ?? ""
  const corner = top.indexOf("╭", 1)
  assert.ok(corner > 0, "the explorer's top row has two boxes")
  return corner
}

/** The details pane's rows inside its border, without the scroll bar's thumb, with each run of spaces made one. */
function pane(app: TestApp) {
  const x = detailsColumn(app)
  return app
    .screen()
    .slice(2)
    .map((line) =>
      line
        .slice(x + 1)
        .replace(/│\s*$/, "")
        .replace(/┃\s*$/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
}

/** The details pane's rows that are drawn highlighted, as `pane` gives them. */
function highlightedRows(app: TestApp) {
  // Inside the border and the pane's padding.
  const x = detailsColumn(app) + 2
  return pane(app).filter((_, row) => app.cell(x, row + 2).inverse)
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
    assert.equal(pane(app)[0], "1 Status")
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

  test("shows a portal's phase, message, URL, namespace, workshops, environments, sessions and admin password", async () => {
    const { app } = await open("healthy-install", { columns: 120, rows: 40 })
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io")
    assert.deepEqual(pane(app).slice(0, 20), [
      "1 Status 2 Events 3 Pods 4 YAML",
      "",
      "Phase Running",
      "Message –",
      "URL https://solo-io-ui.default.educates.test",
      "Namespace solo-io-ui",
      "Workshops lab-a01-llm-consumption",
      "lab-a04-llm-guardrails",
      "lab-b01-federate-mcp",
      "lab-b03-mcp-oauth",
      "lab-a01-kagent-getting-started",
      "lab-a02-operations-agent",
      "lab-a03-agent-skills",
      "lab-b01-kmcp-servers",
      "lab-b02-agent-mcp-tools",
      "lab-c01-agents-over-a2a",
      "lab-c02-delegate-from-a-coding-agent",
      "Environments 11",
      "Sessions none",
      "Admin password •••••••• y copies it",
    ])
    const phase = app.find("Running")
    assert.ok(phase)
    assert.equal(app.cell(phase.x, phase.y).fg, 2, "the phase is drawn in its group's colour")
  })

  test("asks for a portal, an environment, a session or a workshop while a root is selected", async () => {
    const { app } = await open("healthy-install")
    const hint = "Select a portal, an environment, a session or a workshop to see its status."
    // It wraps at the pane's edge.
    assert.deepEqual(pane(app).slice(2, 5), [
      "Select a portal, an environment, a session or a workshop to see its",
      "status.",
      "",
    ])
    app.press("end")
    assert.equal(title(app), "Details", "the Workshops root is selected")
    assert.equal(pane(app).slice(2, 4).join(" "), hint)
  })

  test("shows an environment's phase, message, workshop, portal, namespace, capacity, reserved and sessions", async () => {
    const { app, scenario } = await open("session-lifecycle")
    scenario.releaseThrough((document) => document.value.object.status?.educates?.phase === "Allocated")
    for (const key of ["down", "down", "down", "down", "down", "down"]) {
      app.press(key)
    }
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    assert.deepEqual(pane(app).slice(2, 11), [
      "Phase Running",
      "Message –",
      "Workshop lab-a01-kagent-getting-started",
      "Portal solo-io",
      "Namespace solo-io-w05",
      "Capacity 2",
      "Reserved 0",
      "Sessions 1 Allocated",
      "",
    ])
  })

  test("shows a session's phase, message, URL, environment, portal, workshop, namespace, age and allocation", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-19T17:01:40Z") })
    const { app, scenario } = await open("session-lifecycle")
    const allocations = scenario.documents.filter((document) => document.watch === "watch.workshopallocations")
    scenario.releaseThrough((document) => document === allocations[3])
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down"]) {
      app.press(key)
    }
    assert.equal(title(app), "WorkshopSession solo-io-w05-7ctf")
    assert.deepEqual(pane(app).slice(2, 13), [
      "Phase Allocated",
      "Message –",
      "URL https://solo-io-w05-7ctf.default.educates.test",
      "Environment solo-io-w05",
      "Portal solo-io",
      "Workshop lab-a01-kagent-getting-started",
      "Namespace solo-io-w05-7ctf",
      "Age 5m",
      "Allocation Allocated",
      "User solo-io_chpfjccstdud4d7xf376mlfzde",
      "",
    ])
  })

  test("moves a session's age on as time passes, with no key pressed", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-19T17:01:40Z") })
    const { app, scenario } = await open("session-lifecycle")
    const allocations = scenario.documents.filter((document) => document.watch === "watch.workshopallocations")
    scenario.releaseThrough((document) => document === allocations[3])
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down"]) {
      app.press(key)
    }
    assert.ok(pane(app).includes("Age 5m"), pane(app).join("\n"))
    t.mock.timers.tick(60_000)
    await flush()
    assert.ok(pane(app).includes("Age 6m"), pane(app).join("\n"))
  })

  test("shows a workshop's title, difficulty, duration, URL, the portals listing it and the environments running it", async () => {
    const { app, scenario } = await open("throwaway-environments", { columns: 120, rows: 40 })
    scenario.release()
    for (const key of ["end", "enter", "down", "down"]) {
      app.press(key)
    }
    assert.equal(title(app), "Workshop lab-a01-llm-consumption")
    assert.deepEqual(pane(app).slice(2, 10), [
      "Title Program agentgateway for LLM Consumption",
      "Difficulty beginner",
      "Duration 30m",
      "URL –",
      "Portals solo-io",
      "Environments educates-tui-fixture-orphan",
      "solo-io-w01",
      "",
    ])
  })

  test("follows the store while it is shown, with no key pressed", async () => {
    const { app, scenario } = await open("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down"]) {
      app.press(key)
    }
    const phase = () => pane(app)[2]
    assert.equal(phase(), "Phase –")
    assert.equal(pane(app)[10], "Allocation none")

    scenario.releaseThrough((document) => document === sessions[1])
    assert.equal(phase(), "Phase Allocating")
    const at = app.find("Allocating")
    assert.ok(at)
    assert.equal(app.cell(at.x, at.y).fg, 3, "a progressing phase is drawn in its colour")

    scenario.releaseThrough((document) => document.watch === "watch.workshopallocations")
    assert.equal(phase(), "Phase Allocated")
    assert.equal(pane(app)[10], "Allocation –")
    assert.equal(pane(app)[11], "User solo-io_chpfjccstdud4d7xf376mlfzde")

    // The session goes, and the selection with it, to its environment.
    scenario.release()
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    assert.equal(pane(app)[9], "Sessions none")
  })

  test("Tab moves the focus between the tree and the details pane, and the help line names its keys", async () => {
    const { app } = await open("healthy-install", { columns: 290, rows: 30 })
    const help = () => app.screen()[29]?.trim() ?? ""
    const treeKeys = "up move up · down move down · enter expand or collapse"
    const detailsKeys = "up previous field · down next field · home first field · end last field"
    assert.ok(help().startsWith(treeKeys), help())
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io")

    app.press("tab")
    assert.ok(help().startsWith(detailsKeys), help())
    assert.ok(help().endsWith("? help · q quit · tab next pane · 1-4 tabs · c switch context · o open URL · y copy · a hide stream · m maximize stream · / filter stream · f follow node"), help())
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io", "down moves in the details pane, not in the tree")

    // The strip comes before the tree in the cycle, so back to the tree is Shift+Tab.
    app.press("shift+tab")
    assert.ok(help().startsWith(treeKeys), help())
    app.press("down")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w01")

    app.press("tab")
    assert.ok(help().startsWith(detailsKeys), help())
  })

  test("keeps the focus in the details pane from one tab to another, and leaves it in the tree", async () => {
    const { app } = await open("healthy-install", { columns: 290, rows: 30 })
    const help = () => app.screen()[29]?.trim() ?? ""
    const keys = new Map([
      ["1", "up previous field"],
      ["2", "up previous event"],
      ["3", "up previous pod"],
      ["4", "up scroll up"],
    ])
    app.press("down")
    app.press("2")
    assert.ok(help().startsWith("up move up"), `2 leaves the focus in the tree: ${help()}`)
    app.press("1")
    app.press("tab")
    for (const key of ["2", "3", "4", "1", "3", "2", "4", "3", "1"]) {
      app.press(key)
      assert.ok(help().startsWith(keys.get(key) ?? ""), `after ${key}: ${help()}`)
    }
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io", "down moves in the details pane, not in the tree")
  })

  test("the help line offers only the tabs and the URL the selected node has, its tabs as one entry", async () => {
    const { app } = await open("healthy-install", { columns: 290, rows: 30 })
    const help = () => app.screen()[29]?.trim() ?? ""
    /** The tab keys and the open key the help line offers. */
    const offered = () => help().match(/\b[1-4]\S* (\/ [1-4] )?tabs?\b|\b[1-4] \w+ tab\b|\bo open URL\b/g) ?? []
    assert.deepEqual(offered(), [], "the Portals root, which has only the Status")
    app.press("down")
    assert.deepEqual(offered(), ["1-4 tabs", "o open URL"], "a portal")
    app.press("down")
    assert.deepEqual(offered(), ["1-4 tabs"], "an environment")
    // The Workshops root, then its first workshop.
    app.press("end")
    assert.deepEqual(offered(), [], "the Workshops root")
    app.press("enter")
    app.press("down")
    assert.deepEqual(offered(), ["1 / 4 tabs"], "a workshop, which the recording gives no URL")
    app.press("shift+tab")
    assert.deepEqual(offered(), ["1 / 4 tabs"], "the strip")
  })

  test("highlights one field at a time while it has the focus, moving with the arrows only", async () => {
    const { app } = await open("healthy-install", { columns: 120, rows: 40 })
    app.press("down")
    assert.deepEqual(highlightedRows(app), [], "nothing is highlighted while the tree has the focus")

    app.press("tab")
    assert.deepEqual(highlightedRows(app), ["Phase Running"])
    app.press("down")
    assert.deepEqual(highlightedRows(app), ["Message –"])
    app.press("down")
    assert.deepEqual(highlightedRows(app), ["URL https://solo-io-ui.default.educates.test"])
    app.press("up")
    app.press("up")
    app.press("up")
    assert.deepEqual(highlightedRows(app), ["Phase Running"], "the highlight stops at the first field")
    app.press("end")
    assert.deepEqual(highlightedRows(app), ["Admin password •••••••• y copies it"])
    app.press("down")
    assert.deepEqual(highlightedRows(app), ["Admin password •••••••• y copies it"], "and at the last")
    app.press("k")
    assert.deepEqual(highlightedRows(app), ["Admin password •••••••• y copies it"], "k doesn't move it")
    app.press("home")
    app.press("j")
    assert.deepEqual(highlightedRows(app), ["Phase Running"], "j doesn't move it")
    for (const key of ["down", "down", "down", "down"]) {
      app.press(key)
    }
    const workshops = highlightedRows(app)
    assert.equal(workshops.length, 11, "a field's every row is highlighted")
    assert.equal(workshops[0], "Workshops lab-a01-llm-consumption")

    app.press("tab")
    assert.deepEqual(highlightedRows(app), [])
  })

  test("keeps the highlighted field in view, and starts at the first field of each node", async () => {
    const { app } = await open("healthy-install", { columns: 120, rows: 20 })
    app.press("down")
    app.press("tab")
    const shown = () => pane(app).filter((row) => row !== "")
    assert.equal(shown()[1], "Phase Running")
    app.press("end")
    assert.deepEqual(highlightedRows(app), ["Admin password •••••••• y copies it"])
    assert.ok(!shown().includes("Phase Running"), "the Status scrolled down")
    app.press("home")
    assert.equal(shown()[1], "Phase Running")
    assert.deepEqual(highlightedRows(app), ["Phase Running"])

    app.press("end")
    app.press("shift+tab")
    app.press("down")
    app.press("tab")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w01")
    assert.deepEqual(highlightedRows(app), ["Phase Running"])
  })

  test("keeps the highlight on its field as the store changes", async () => {
    const { app, scenario } = await open("session-lifecycle")
    const sessions = scenario.documents.filter((document) => document.watch === "watch.workshopsessions")
    scenario.releaseThrough((document) => document === sessions[0])
    for (const key of ["down", "down", "down", "down", "down", "down", "enter", "down", "tab", "end", "up"]) {
      app.press(key)
    }
    assert.deepEqual(highlightedRows(app), ["Allocation none"])
    scenario.releaseThrough((document) => document.watch === "watch.workshopallocations")
    assert.deepEqual(highlightedRows(app), ["Allocation –"])
  })

  test("scrolls with the wheel, leaving the highlight where it is", async () => {
    const { app } = await open("healthy-install", { columns: 120, rows: 20 })
    app.press("down")
    app.press("tab")
    const at = app.find("Phase")
    assert.ok(at)
    app.wheel(at.x + 4, at.y, "down")
    assert.ok(!pane(app).includes("Phase Running"), "the Status scrolled down")
    assert.deepEqual(highlightedRows(app), [], "the highlighted field is out of view")
    app.press("down")
    assert.deepEqual(highlightedRows(app), ["Message –"], "a move brings it back into view")
  })

  test("lists its keys, Tab's and 1's in the full help", async () => {
    const { app } = await open("healthy-install")
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    const rows = [
      "up previous field",
      "down next field",
      "home first field",
      "end last field",
      "tab next pane",
      "1 Status tab",
    ]
    for (const row of rows) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the full help lists "${row}"`,
      )
    }
  })

  test("wraps a long value beside its label", async () => {
    const { app, scenario } = await open("healthy-install", { columns: 100, rows: 30 })
    const recorded = scenario.documents.find((document) => document.watch === "watch.workshopenvironments")?.value
    assert.ok(recorded)
    const message = "Workshop lab-a01-llm-consumption is not available, so no session of it can start yet."
    scenario.print("watch.workshopenvironments", {
      type: "MODIFIED",
      object: {
        ...recorded.object,
        metadata: { ...recorded.object.metadata, resourceVersion: "1" },
        status: { educates: { ...recorded.object.status?.educates, phase: "Failed", message } },
      },
    })
    app.press("down")
    app.press("down")
    assert.equal(title(app), "WorkshopEnvironment solo-io-w01")
    // The pane is 60 columns: 55 inside its border, its padding and the scroll bar's column, and
    // 44 beside the labels' 11.
    assert.deepEqual(pane(app).slice(2, 7), [
      "Phase Failed",
      "Message Workshop lab-a01-llm-consumption is not",
      "available, so no session of it can start",
      "yet.",
      "Workshop lab-a01-llm-consumption",
    ])
    const at = app.find("available, so")
    const label = app.find("Message")
    assert.ok(at && label)
    assert.equal(at.x, label.x + "Namespace  ".length, "a wrapped line starts under the value")
  })
})

/** The open tab's label, which the tab row draws underlined. */
function openTab(app: TestApp) {
  const x = detailsColumn(app)
  const row = app.screen()[2] ?? ""
  let label = ""
  for (let at = x + 1; at < row.length; at++) {
    if (app.cell(at, 2).underline) {
      label += row[at]
    }
  }
  return label.trim()
}

/** The open tab after each key, pressed in turn. */
function tabsAfter(app: TestApp, ...keys: string[]) {
  return keys.map((key) => {
    app.press(key)
    return openTab(app)
  })
}

describe("the details pane's tabs", () => {
  test("cycle with Left and Right from the tree on a portal, an environment and a session, wrapping, and leave the focus in the tree", async () => {
    const { app, runner, scenario } = await open("session-lifecycle")
    // The recording has no pods of the portal's namespace or the environment's: their Pods tabs wait.
    for (const namespace of ["solo-io-ui", "solo-io-w05"]) {
      for (const args of [["-o", "json"], ["--watch", "--output-watch-events", "-o", "json"]]) {
        runner.on(scenario.line(["get", "pods", "-n", namespace, ...args])).hangs()
      }
    }
    scenario.releaseThrough((document) => document.watch === "watch.workshopsessions")
    const all = ["2 Events", "3 Pods", "4 YAML", "1 Status", "4 YAML", "3 Pods", "2 Events", "1 Status"]
    const keys = ["right", "right", "right", "right", "left", "left", "left", "left"]
    app.press("down")
    assert.equal(title(app), "TrainingPortal solo-io")
    assert.equal(openTab(app), "1 Status")
    assert.deepEqual(tabsAfter(app, ...keys), all, "a portal")
    assert.equal(app.focused(), "tree/content")
    assert.equal(title(app), "TrainingPortal solo-io", "the selection stays")

    for (const _ of ["w01", "w02", "w03", "w04", "w05"]) {
      app.press("down")
    }
    assert.equal(title(app), "WorkshopEnvironment solo-io-w05")
    assert.deepEqual(tabsAfter(app, ...keys), all, "an environment")
    app.press("enter")
    app.press("down")
    assert.equal(title(app), "WorkshopSession solo-io-w05-7ctf")
    assert.deepEqual(tabsAfter(app, ...keys), all, "a session")
    assert.equal(app.focused(), "tree/content")
  })

  test("cycle through Status and YAML on a workshop, and stay on the Status of a node that has only it", async () => {
    const { app } = await open("healthy-install")
    assert.equal(title(app), "Details", "the Portals root is selected")
    assert.deepEqual(tabsAfter(app, "right", "left"), ["1 Status", "1 Status"])
    app.press("end")
    app.press("enter")
    app.press("down")
    assert.match(title(app), /^Workshop /)
    assert.deepEqual(tabsAfter(app, "right", "right", "left", "left"), ["4 YAML", "1 Status", "4 YAML", "1 Status"])
  })

  test("cycle with Left and Right in the details pane, wrapping, keeping the focus in it on every tab", async () => {
    const { app } = await open("healthy-install", { columns: 290, rows: 30 })
    const help = () => app.screen()[29]?.trim() ?? ""
    app.press("down")
    app.press("tab")
    const expected = [
      ["2 Events", "up previous event"],
      ["3 Pods", "up previous pod"],
      ["4 YAML", "up scroll up"],
      ["1 Status", "up previous field"],
      ["4 YAML", "up scroll up"],
      ["3 Pods", "up previous pod"],
      ["2 Events", "up previous event"],
      ["1 Status", "up previous field"],
    ]
    for (const [at, key] of ["right", "right", "right", "right", "left", "left", "left", "left"].entries()) {
      app.press(key)
      const [tab, keys] = expected[at] ?? []
      assert.equal(openTab(app), tab, `after ${key} ${at + 1}`)
      assert.ok(help().startsWith(keys ?? ""), `the details pane keeps the focus on ${tab}: ${help()}`)
    }
    assert.equal(title(app), "TrainingPortal solo-io")
  })

  test("show each tab's number key on the tab row, and 1 to 4 open the same tabs as before", async () => {
    const { app } = await open("healthy-install")
    assert.equal(pane(app)[0], "1 Status", "the Portals root")
    app.press("down")
    assert.equal(pane(app)[0], "1 Status 2 Events 3 Pods 4 YAML", "a portal")
    assert.deepEqual(tabsAfter(app, "3", "4", "2", "1"), ["3 Pods", "4 YAML", "2 Events", "1 Status"])
    app.press("end")
    app.press("enter")
    app.press("down")
    assert.equal(pane(app)[0], "1 Status 4 YAML", "a workshop")
    assert.deepEqual(tabsAfter(app, "4", "2", "3", "1"), ["4 YAML", "4 YAML", "4 YAML", "1 Status"])
  })

  test("name Left and Right in the help line while the selected node has tabs to cycle, and in the full help", async () => {
    const { app } = await open("healthy-install", { columns: 300, rows: 30 })
    const help = () => app.screen()[29]?.trim() ?? ""
    assert.ok(!help().includes("previous tab"), `the Portals root has only its Status: ${help()}`)
    app.press("down")
    assert.ok(help().startsWith("up move up · down move down · enter expand or collapse · left previous tab · right next tab · ? help"), help())
    app.press("tab")
    assert.ok(
      help().startsWith("up previous field · down next field · home first field · end last field · left previous tab · right next tab · ? help"),
      help(),
    )
    app.press("right")
    assert.ok(help().startsWith("up previous event · down next event · left previous tab · right next tab · ? help"), help())

    app.resize(300, 50)
    app.press("?")
    const lines = app.screen().map((line) => line.replace(/\s+/g, " "))
    for (const row of ["│ left previous tab", "│ right next tab"]) {
      assert.ok(
        lines.some((line) => line.includes(row)),
        `the full help lists "${row}"`,
      )
    }
  })
})
