#!/usr/bin/env node
import { runApp } from "tui"
import { launch } from "./src/launch.ts"
import { createNodeRunner } from "./src/runner/node-runner.ts"
import { startSources } from "./src/sources/sources.ts"
import { createStore } from "./src/store/store.ts"
import { createViewer } from "./src/views/viewer.ts"

const runner = createNodeRunner()
const launched = await launch(process.argv.slice(2), runner)
if (launched.kind === "exit") {
  process.stdout.write(launched.stdout)
  process.stderr.write(launched.stderr)
  process.exit(launched.code)
}

const store = createStore(launched.context)
// The sources start before the viewer listens to the store, so nothing redraws before the app runs.
const sources = startSources({ runner, context: launched.context, store })
const app = runApp({
  ...createViewer({
    runner,
    context: launched.context,
    store,
    sources,
    quit: () => app.stop(),
    redraw: () => app.redraw(),
  }),
  // A closed pane or a kill ends the app without its keys: the watches and subprocesses stop all the same.
  onSignal: () => {
    sources.stop()
    runner.stopAll()
  },
})
const code = await app.done()
sources.stop()
runner.stopAll()
process.exit(code)
