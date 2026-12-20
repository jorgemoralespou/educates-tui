import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { afterEach, describe, mock, test } from "node:test"
import { loadAll } from "js-yaml"
import { createTestApp } from "tui"
import { createFakeRunner, type FakeRunner } from "../runner/fake-runner.ts"
import {
  flush,
  notInstalled,
  playScenario,
  recordedFailure,
  type Scenario,
  type WatchDocument,
} from "../runner/scenario.ts"
import { RESOURCES, startSources } from "../sources/sources.ts"
import { createStore } from "../store/store.ts"
import { createViewer } from "./viewer.ts"

type TestApp = ReturnType<typeof createTestApp>

/** The destructive role's palette colour in the default theme: a failing watch's. */
const RED = 1
/** The success role's palette colour in the default theme: a ready resource's. */
const GREEN = 2

/**
 * Runs the whole app on a recorded scenario and a mocked clock, up to the end of the first
 * lists. `script` changes the scenario's commands before the sources start.
 */
async function open(
  name: string,
  script: (runner: FakeRunner, scenario: Scenario) => void = () => {},
  columns = 100,
) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const runner = createFakeRunner()
  const scenario = playScenario(runner, name)
  script(runner, scenario)
  const store = createStore()
  let app: TestApp | undefined
  let quits = 0
  const viewer = createViewer({
    runner,
    context: scenario.context,
    store,
    quit: () => quits++,
    redraw: () => {
      app?.frame.redraw()
      app?.settle()
    },
  })
  app = createTestApp({ ...viewer, columns, rows: 30 })
  startSources({ runner, context: scenario.context, store })
  await flush()
  return { app, runner, scenario, quits: () => quits }
}

/** Moves the mocked clock on by `ms`, then lets the processes it started answer. */
async function tick(ms: number) {
  mock.timers.tick(ms)
  await flush()
}

/** Scripts every Educates list to fail as kubectl does on a server without the resource type. */
function withoutEducates(runner: FakeRunner, scenario: Scenario) {
  for (const { resource } of RESOURCES) {
    const missing = notInstalled(resource)
    runner.on(scenario.line(["get", resource, "-o", "json"])).fails(missing.stderr, missing.code)
  }
}

/** The explorer's text, inside its border, which ends at the corner on its top row. */
function explorer(app: TestApp) {
  const screen = app.screen()
  const top = app.find("Explorer")?.y ?? 1
  const bottom = app.find("Activity")?.y ?? screen.length
  const border = (screen[top] ?? "").indexOf("╮")
  return screen
    .slice(top + 1, bottom - 1)
    .map((line) => line.slice(1, border).trim())
    .filter((line) => line !== "")
}

function strip(app: TestApp) {
  return app.screen()[0] ?? ""
}

/** The details pane's title, in the top border of the explorer's second box. */
function detailsTitle(app: TestApp) {
  const top = app.screen()[1] ?? ""
  const corner = top.indexOf("╭", 1)
  assert.ok(corner > 0, "the explorer's top row has two boxes")
  return top
    .slice(corner)
    .replace(/^╭─*\s*/, "")
    .replace(/\s*─*╮$/, "")
}

/** Whether the strip is drawn as having the focus: its context in the highlight. */
function stripHighlighted(app: TestApp) {
  return app.cell(1, 0).inverse
}

/** The cell of the strip where its word `word` starts. */
function wordCell(app: TestApp, word: string) {
  const at = ` ${strip(app)} `.indexOf(` ${word} `)
  assert.ok(at >= 0, `the strip has the word "${word}": ${strip(app)}`)
  return app.cell(at, 0)
}

describe("the strip", () => {
  afterEach(() => mock.timers.reset())

  test("shows the cluster's phase, mode and services, then the platform's components, each in its condition's colour", async () => {
    const { app } = await open("healthy-install", undefined, 120)
    assert.equal(
      strip(app),
      " context kind-educates · cluster Ready Managed · certs ingress dns policy · secrets sessions lookup",
    )
    for (const word of ["Ready", "certs", "ingress", "policy", "secrets", "sessions", "lookup"]) {
      assert.equal(wordCell(app, word).fg, GREEN, `${word} is drawn as ready`)
    }
    // The cluster reports no DNSReady, as one that manages no DNS doesn't.
    assert.equal(wordCell(app, "dns").dim, true, "dns is drawn as unknown")
    assert.notEqual(wordCell(app, "dns").fg, GREEN)
  })

  test("shows a dash after a resource the cluster doesn't hold, in an unknown resource's colour", async () => {
    const empty = '{"apiVersion": "v1", "items": [], "kind": "List"}\n'
    const { app } = await open(
      "healthy-install",
      (runner, scenario) => {
        for (const resource of ["educatesclusterconfigs.config.educates.dev", "lookupservices.platform.educates.dev"]) {
          runner.on(scenario.line(["get", resource, "-o", "json"])).returns(empty)
        }
      },
      120,
    )
    assert.equal(strip(app), " context kind-educates · cluster – · certs ingress dns policy · secrets sessions lookup –")
    const dashes = [...strip(app)].flatMap((character, at) => (character === "–" ? [at] : []))
    assert.equal(dashes.length, 2)
    for (const at of dashes) {
      assert.equal(app.cell(at, 0).dim, true)
    }
    for (const word of ["certs", "ingress", "policy", "lookup"]) {
      assert.equal(wordCell(app, word).dim, true, `${word} is drawn as unknown`)
    }
    assert.equal(wordCell(app, "secrets").fg, GREEN)
  })

  test("colours a component by its Ready condition as it flips", async () => {
    const played: { flip?: Scenario } = {}
    // The flip's recording has only the installer resources: the others come from the healthy one.
    const { app } = await open(
      "healthy-install",
      (runner) => (played.flip = playScenario(runner, "installer-condition-flip")),
      120,
    )
    const { flip } = played
    assert.ok(flip)
    const line = strip(app)
    const flips = flip.documents.filter((document) => document.watch === "watch.lookupservices")
    assert.equal(wordCell(app, "lookup").fg, GREEN)

    flip.releaseThrough((document) => document === flips[1])
    assert.equal(wordCell(app, "lookup").fg, RED, "lookup is drawn as failed while Ready is False")
    assert.equal(wordCell(app, "sessions").fg, GREEN)
    assert.equal(strip(app), line)

    flip.releaseThrough((document) => document === flips[2])
    assert.equal(wordCell(app, "lookup").fg, GREEN)
  })

  test("joins the Tab cycle before the tree, and the details pane shows it while it is selected", async () => {
    const { app } = await open("healthy-install", undefined, 120)
    assert.equal(detailsTitle(app), "Details")
    assert.equal(stripHighlighted(app), false, "the tree has the focus first")

    app.press("shift+tab")
    assert.equal(stripHighlighted(app), true)
    assert.equal(detailsTitle(app), "Health")
    app.press("tab")
    assert.equal(stripHighlighted(app), false)
    assert.equal(detailsTitle(app), "Details", "the tree takes the selection back with the focus")
    app.press("down")
    assert.equal(detailsTitle(app), "TrainingPortal solo-io")

    app.press("tab")
    app.press("tab")
    app.press("tab")
    assert.equal(stripHighlighted(app), true, "Tab goes round from the stream to the strip")
    assert.equal(detailsTitle(app), "Health")
    app.press("shift+tab")
    app.press("shift+tab")
    assert.equal(stripHighlighted(app), false)
    assert.equal(detailsTitle(app), "Health", "the details pane keeps the strip with the focus")
  })

  test("leaves the tree's row unmarked while the details pane shows it, and the tree marks it again with the focus", async () => {
    const { app } = await open("healthy-install", undefined, 120)
    /** How the row that starts with `name` draws its name and its details, by their first cells. */
    const rowStyle = (name: string) => {
      const y = app.screen().findIndex((line) => line.includes(` ${name}  `))
      const x = (app.screen()[y] ?? "").indexOf(` ${name}  `) + 1
      return [app.cell(x, y), app.cell(x + name.length + 2, y)].map((cell) => ({
        fg: cell.fg,
        bold: cell.bold,
        dim: cell.dim,
        inverse: cell.inverse,
      }))
    }
    // The portal and an environment, both ready: drawn alike unless one of them is marked.
    const portal = () => rowStyle("solo-io")
    const environment = () => rowStyle("solo-io-w01")
    app.press("down")
    assert.equal(portal()[0]?.inverse, true, "the tree has the focus on the portal")
    app.press("tab")
    assert.notDeepEqual(portal(), environment(), "the details pane shows the portal, which the tree marks")

    app.press("shift+tab")
    app.press("shift+tab")
    assert.equal(detailsTitle(app), "Health")
    assert.deepEqual(portal(), environment(), "the details pane shows the strip")
    // Round to the details pane by the stream, so the tree takes no focus on the way.
    app.press("shift+tab")
    app.press("shift+tab")
    assert.equal(detailsTitle(app), "Health", "the details pane keeps the strip with the focus")
    assert.deepEqual(portal(), environment())
    app.press("shift+tab")
    assert.equal(portal()[0]?.inverse, true, "the tree has the focus on the portal again")
  })

  test("is selected by a click, and the tree by a click on one of its rows", async () => {
    const { app } = await open("healthy-install", undefined, 120)
    app.click(20, 0)
    assert.equal(stripHighlighted(app), true)
    assert.equal(detailsTitle(app), "Health")
    const portal = app.find("solo-io")
    assert.ok(portal)
    app.click(portal.x, portal.y)
    assert.equal(stripHighlighted(app), false)
    assert.equal(detailsTitle(app), "TrainingPortal solo-io")
  })

  test("is marked while a watch is retrying, in a failing watch's colour, until it recovers", async () => {
    const { app, scenario } = await open("healthy-install")
    assert.doesNotMatch(strip(app), /retrying/)

    const lost = recordedFailure("failing-watch", "watch.trainingportals")
    scenario.cue("watch.trainingportals").fail(lost.stderr, lost.code)
    await flush()
    // The line gives way to the mark, cut with an ellipsis.
    assert.match(strip(app), /…\s+! 1 watch retrying$/)
    const mark = app.find("1 watch retrying")
    assert.ok(mark)
    assert.equal(app.cell(mark.x, mark.y).fg, RED)

    await tick(500)
    scenario.cue("watch.workshopsessions").fail(lost.stderr, lost.code)
    await flush()
    assert.match(strip(app), /\b2 watches retrying$/)

    await tick(500)
    assert.match(strip(app), /\b1 watch retrying$/)
    await tick(500)
    assert.doesNotMatch(strip(app), /retrying/)
    assert.match(strip(app), /\bkind-educates\b/)
  })

  test("and the explorer say when the context has no Educates 4 install, and the app stays up", async () => {
    const { app, quits } = await open("no-educates-install", withoutEducates)
    assert.match(strip(app), /^ context kind-educates · no Educates 4 install$/)
    assert.deepEqual(explorer(app), [
      "This context has no Educates 4 install.",
      "The app looks for one every 30 seconds.",
    ])
    assert.equal(app.find("Details"), null, "there is no details pane without an install")

    app.press("?")
    assert.ok(app.find("Keys"), "the app still takes keys")
    app.press("escape")
    await tick(30_000)
    assert.match(strip(app), /no Educates 4 install$/)
    assert.equal(quits(), 0)
  })

  test("and the explorer show an install that appears later, with no restart", async () => {
    const { app, runner } = await open("no-educates-install", withoutEducates, 120)
    playScenario(runner, "healthy-install")
    await tick(30_000)
    assert.equal(
      strip(app),
      " context kind-educates · cluster Ready Managed · certs ingress dns policy · secrets sessions lookup",
    )
    assert.deepEqual(explorer(app).slice(0, 2), ["▾ Portals", "▾ solo-io  11 environments"])
    assert.ok(app.find("Details"), "the details pane comes with the install")
  })
})

/** The details pane's rows inside its border, without the scroll bar's thumb, with each run of spaces made one. */
function pane(app: TestApp) {
  const x = (app.screen()[1] ?? "").indexOf("╭", 1)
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

/** The rows of `rows` from the one that is `first` on, `count` of them. */
function rowsFrom(rows: readonly string[], first: string, count: number) {
  const at = rows.indexOf(first)
  assert.ok(at >= 0, `the pane has the row "${first}"`)
  return rows.slice(at, at + count)
}

/** The cell where `word` starts on the details pane's first row that reads `row`, as `pane` gives it. */
function cellIn(app: TestApp, row: string, word: string) {
  const at = pane(app).indexOf(row)
  assert.ok(at >= 0, `the pane has the row "${row}"`)
  const x = (app.screen()[1] ?? "").indexOf("╭", 1)
  const line = app.screen()[at + 2] ?? ""
  return app.cell(line.indexOf(word, x + 1), at + 2)
}

/**
 * The rows the open tab shows below the tab row, with their indentation, inside the pane's
 * border and padding and short of the scroll bar's column.
 */
function tabRows(app: TestApp) {
  const left = (app.screen()[1] ?? "").indexOf("╭", 1)
  const screen = app.screen()
  const bottom = screen.findIndex((line, y) => y > 1 && line[left] === "╰")
  // The right border, the padding and the scroll bar's column.
  const right = (screen[1] ?? "").length - 3
  return screen.slice(4, bottom).map((line) => line.slice(left + 2, right).trimEnd())
}

type RecordedObject = WatchDocument["object"]

/** The objects of a scenario's recorded list of `resource`, before the watches started. */
function listed(scenario: string, resource: string): RecordedObject[] {
  const file = new URL(`../../test/fixtures/${scenario}/list-before.${resource}.out`, import.meta.url)
  return (JSON.parse(readFileSync(file, "utf8")) as { items: RecordedObject[] }).items
}

/** A recorded object as the YAML tab shows it: without its managed fields. */
function withoutManagedFields(object: RecordedObject) {
  const { managedFields: _managedFields, ...metadata } = object.metadata
  return { ...object, metadata }
}

/** A list with nothing in it, as kubectl prints one. */
const EMPTY = '{"apiVersion": "v1", "items": [], "kind": "List"}\n'

/** Plays the flip's recording over the healthy one: the flip has only the installer resources. */
function withFlip(played: { flip?: Scenario }) {
  return (runner: FakeRunner) => {
    played.flip = playScenario(runner, "installer-condition-flip")
  }
}

describe("the strip's details", () => {
  afterEach(() => mock.timers.reset())

  /** Opens `name` on a screen wide and tall enough for the whole Status unwrapped, with the strip selected. */
  async function selected(name: string, script?: (runner: FakeRunner, scenario: Scenario) => void) {
    const opened = await open(name, script, 240)
    opened.app.resize(240, 160)
    opened.app.press("shift+tab")
    assert.equal(detailsTitle(opened.app), "Health")
    return opened
  }

  test("show each installer resource's phase, conditions and installed version, and the bundled charts", async () => {
    const { app } = await selected("healthy-install")
    const rows = pane(app).filter((row) => row !== "")
    assert.equal(rows[0], "1 Status 4 YAML")
    assert.deepEqual(rowsFrom(rows, "EducatesClusterConfig Ready", 5), [
      "EducatesClusterConfig Ready",
      "Mode Managed",
      "PackageImageMountAvailable True · ClusterSupportsImageVolumes",
      "API server 1.36; all 1 nodes meet kubelet 1.35 and containerd 2.1 or CRI-O 1.31",
      "since 2026-12-14T16:24:44Z",
    ])
    assert.deepEqual(rowsFrom(rows, "CertificatesReady True · CertificateIssued", 3), [
      "CertificatesReady True · CertificateIssued",
      "wildcard Certificate is Ready",
      "since 2026-12-14T16:25:03Z",
    ])
    assert.deepEqual(rowsFrom(rows, "Bundled charts cert-manager v1.21.3", 3), [
      "Bundled charts cert-manager v1.21.3",
      "contour 0.9.0",
      "kyverno 3.9.2",
    ])
    assert.deepEqual(rowsFrom(rows, "LookupService Ready", 11), [
      "LookupService Ready",
      "Installed version 4.0.0-alpha.16",
      "ClusterConfigAvailable True · ClusterConfigReady",
      "EducatesClusterConfig 'cluster' is Ready",
      "since 2026-12-14T16:25:50Z",
      "Deployed True · ChartInstalled",
      "lookup-service chart 4.0.0-alpha.16 installed in namespace educates",
      "since 2026-12-14T16:25:51Z",
      "Ready True · LookupServiceReady",
      "lookup-service is installed and rolled out",
      "since 2026-12-16T09:48:18Z",
    ])
    const headings = rows.filter((row) => /^(EducatesClusterConfig|SecretsManager|SessionManager|LookupService) \S+$/.test(row))
    assert.deepEqual(headings, [
      "EducatesClusterConfig Ready",
      "SecretsManager Ready",
      "SessionManager Ready",
      "LookupService Ready",
    ])
    const all = pane(app)
    assert.equal(all[all.indexOf("SecretsManager Ready") - 1], "", "an empty row comes before each section but the first")
    assert.equal(all[all.indexOf("EducatesClusterConfig Ready") - 2], "1 Status 4 YAML", "the first starts the Status")
    assert.ok(rows.includes("SessionManager Ready") && rows.includes("Installed version 4.0.0-alpha.16"))
    assert.ok(rows.includes("RemoteAccessDeployed True · Installed"), "SessionManager's conditions are there too")

    assert.equal(cellIn(app, "LookupService Ready", "LookupService").bold, true, "a resource's kind is a heading")
    assert.equal(cellIn(app, "LookupService Ready", "Ready").fg, GREEN, "its phase is drawn as ready")
    assert.equal(cellIn(app, "Mode Managed", "Mode").dim, true, "a field's label is muted")
    assert.equal(cellIn(app, "Ready True · LookupServiceReady", "True").fg, GREEN, "a condition's status as ready")
    const message = cellIn(app, "lookup-service is installed and rolled out", "lookup-service")
    assert.notEqual(message.fg, GREEN, "its message in the pane's own colour")
    assert.equal(message.bold, false)
  })

  test("follow a condition as it flips, with no key pressed", async () => {
    const played: { flip?: Scenario } = {}
    const { app } = await selected("healthy-install", withFlip(played))
    const { flip } = played
    assert.ok(flip)
    const flips = flip.documents.filter((document) => document.watch === "watch.lookupservices")

    flip.releaseThrough((document) => document === flips[1])
    const rows = pane(app).filter((row) => row !== "")
    assert.deepEqual(rowsFrom(rows, "LookupService Installing", 11).slice(8), [
      "Ready False · WaitingForDeployment",
      "lookup-service Deployment has not rolled out yet",
      "since 2026-12-19T16:41:41Z",
    ])
    assert.equal(cellIn(app, "LookupService Installing", "Installing").fg, RED)
    assert.equal(cellIn(app, "Ready False · WaitingForDeployment", "False").fg, RED)

    flip.releaseThrough((document) => document === flips[2])
    assert.ok(pane(app).includes("LookupService Ready"))
    assert.ok(pane(app).includes("since 2026-12-19T16:41:47Z"))
  })

  test("show a resource the cluster doesn't hold as its heading with a dash", async () => {
    const { app } = await selected("healthy-install", (runner, scenario) =>
      runner.on(scenario.line(["get", "lookupservices.platform.educates.dev", "-o", "json"])).returns(EMPTY),
    )
    const all = pane(app)
    const at = all.indexOf("LookupService –")
    assert.ok(at > 0, "the pane has the row LookupService –")
    assert.equal(all[at + 1], "", "and nothing else of it")
    assert.equal(cellIn(app, "LookupService –", "–").dim, true)
    assert.ok(all.includes("SessionManager Ready"))
  })

  test("have only Status and YAML tabs, the YAML holding the four resources without their managed fields", async () => {
    const played: { flip?: Scenario } = {}
    const { app } = await selected("healthy-install", withFlip(played))
    const { flip } = played
    assert.ok(flip)
    app.resize(240, 600)
    app.press("4")
    const tab = app.find("YAML")
    assert.ok(tab)
    assert.ok(app.cell(tab.x, tab.y).underline, "the YAML tab is drawn as the open one")
    const resources = [
      "educatesclusterconfigs",
      "secretsmanagers",
      "sessionmanagers",
      "lookupservices",
    ]
    const shown = () => loadAll(tabRows(app).join("\n")) as RecordedObject[]
    assert.deepEqual(
      shown(),
      resources.flatMap((resource) => listed("installer-condition-flip", resource)),
    )
    assert.equal(tabRows(app).filter((row) => row === "---").length, 3)

    // A watch event carries the managed fields, which the YAML leaves out.
    const installing = flip.documents.filter((document) => document.watch === "watch.lookupservices")[1]
    assert.ok(installing?.value.object.metadata.managedFields)
    flip.releaseThrough((document) => document === installing)
    assert.deepEqual(shown()[3], withoutManagedFields(installing.value.object))

    app.press("3")
    assert.ok(app.cell(tab.x, tab.y).underline, "3 opens no Pods tab")
    assert.equal(pane(app)[0], "1 Status 4 YAML")
    app.press("1")
    assert.ok(pane(app).includes("LookupService Installing"))
  })
})

/** The details pane's rows that are drawn highlighted, as `pane` gives them. */
function highlightedRows(app: TestApp) {
  // Inside the border and the pane's padding.
  const x = (app.screen()[1] ?? "").indexOf("╭", 1) + 2
  return pane(app).filter((_, row) => app.cell(x, row + 2).inverse)
}

/** The help line, the screen's last row. */
function helpLine(app: TestApp) {
  return app.screen().at(-1)?.trim() ?? ""
}

describe("the strip's keys", () => {
  afterEach(() => mock.timers.reset())

  /** Opens `name` with the strip focused, on a screen too short for the whole Status. */
  async function focused(name: string) {
    const opened = await open(name, undefined, 240)
    opened.app.resize(240, 40)
    opened.app.press("shift+tab")
    assert.equal(opened.app.focused(), "strip/content")
    assert.equal(detailsTitle(opened.app), "Health")
    return opened
  }

  test("move and mark the Health's fields with Up and Down, and go to the first and last with Home and End", async () => {
    const { app } = await focused("healthy-install")
    assert.deepEqual(highlightedRows(app), ["EducatesClusterConfig Ready"], "the first field is marked")
    app.press("down")
    assert.deepEqual(highlightedRows(app), ["Mode Managed"])
    app.press("down")
    assert.deepEqual(highlightedRows(app)[0], "PackageImageMountAvailable True · ClusterSupportsImageVolumes")
    app.press("up")
    assert.deepEqual(highlightedRows(app), ["Mode Managed"])
    app.press("end")
    assert.deepEqual(
      highlightedRows(app),
      ["Ready True · LookupServiceReady", "lookup-service is installed and rolled out", "since 2026-12-16T09:48:18Z"],
      "the last field is marked and scrolled into view",
    )
    app.press("home")
    assert.deepEqual(highlightedRows(app), ["EducatesClusterConfig Ready"])
    assert.equal(app.focused(), "strip/content", "the strip keeps the focus")
  })

  test("scroll the Health's YAML with Up and Down", async () => {
    const { app } = await focused("healthy-install")
    app.press("4")
    const rows = tabRows(app)
    assert.equal(rows[0], "apiVersion: config.educates.dev/v1alpha1")
    app.press("down")
    app.press("down")
    assert.equal(tabRows(app)[0], rows[2])
    app.press("up")
    assert.equal(tabRows(app)[0], rows[1])
    assert.equal(app.focused(), "strip/content", "the strip keeps the focus")
  })

  test("jump to the top and the bottom of the Health's YAML with Home and End", async () => {
    const { app } = await focused("healthy-install")
    app.press("4")
    const top = tabRows(app)
    // The whole YAML, on a screen tall enough for it.
    app.resize(240, 1000)
    const whole = tabRows(app)
    assert.equal(whole.at(-1), "", "the tab has rows to spare below the YAML")
    while (whole.at(-1) === "") {
      whole.pop()
    }
    app.resize(240, 40)
    assert.ok(whole.length > top.length, "the YAML is taller than the tab")

    app.press("end")
    assert.deepEqual(tabRows(app), whole.slice(-top.length), "the last rows are in view")
    app.press("home")
    assert.deepEqual(tabRows(app), top)
    assert.equal(app.focused(), "strip/content", "the strip keeps the focus")
  })

  test("cycle the Health's Status and YAML with Left and Right, wrapping, and Tab still moves on to the tree", async () => {
    const { app } = await focused("healthy-install")
    const open = () => (pane(app).at(2)?.startsWith("EducatesClusterConfig ") ? "Status" : tabRows(app)[0])
    const shown = ["right", "right", "left", "left"].map((key) => {
      app.press(key)
      return open()
    })
    assert.deepEqual(shown, [
      "apiVersion: config.educates.dev/v1alpha1",
      "Status",
      "apiVersion: config.educates.dev/v1alpha1",
      "Status",
    ])
    assert.equal(app.focused(), "strip/content", "the strip keeps the focus")

    app.press("tab")
    assert.equal(app.focused(), "tree/content")
    assert.equal(detailsTitle(app), "Details", "the tree's selection, the Portals root, is shown")
  })

  test("unwrap the Health's YAML with w, which Right and Left then scroll sideways", async () => {
    const { app } = await focused("healthy-install")
    // The pane is 67 columns inside, and the widest line, a condition's message, 92.
    app.resize(120, 40)
    app.press("4")
    assert.equal(tabRows(app)[0], "apiVersion: config.educates.dev/v1alpha1")
    app.press("w")
    app.press("right")
    assert.equal(tabRows(app)[0], "es.dev/v1alpha1", "Right scrolls to the widest line's end")
    app.press("left")
    assert.equal(tabRows(app)[0], "apiVersion: config.educates.dev/v1alpha1")
    assert.equal(app.focused(), "strip/content", "the strip keeps the focus")
  })

  test("are named in the help line: the Status's, then the YAML's", async () => {
    const { app } = await focused("healthy-install")
    assert.ok(
      helpLine(app).startsWith("↑↓ field · home/end first/last · ←→ tab · 1/4 tab · y copy"),
      helpLine(app),
    )
    app.press("right")
    assert.ok(helpLine(app).startsWith("↑↓ scroll · home/end top/bottom · w wrap · ←→ tab · 1/4 tab · y copy"), helpLine(app))
  })
})
