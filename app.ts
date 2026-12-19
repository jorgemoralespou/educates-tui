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
const app = runApp({
  ...createViewer({
    runner,
    context: launched.context,
    store,
    quit: () => app.stop(),
    redraw: () => app.redraw(),
  }),
  // A closed pane or a kill ends the app without its keys: the subprocesses stop all the same.
  onSignal: () => runner.stopAll(),
})
startSources({ runner, context: launched.context, store })
const code = await app.done()
runner.stopAll()
process.exit(code)
