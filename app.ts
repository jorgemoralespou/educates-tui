#!/usr/bin/env node
import { runApp } from "tui"
import { launch } from "./src/launch.ts"
import { createNodeRunner } from "./src/runner/node-runner.ts"
import { createViewer } from "./src/views/viewer.ts"

const runner = createNodeRunner()
const launched = await launch(process.argv.slice(2), runner)
if (launched.kind === "exit") {
  process.stdout.write(launched.stdout)
  process.stderr.write(launched.stderr)
  process.exit(launched.code)
}

const app = runApp({
  ...createViewer({ runner, context: launched.context, quit: () => app.stop() }),
  // A closed pane or a kill ends the app without its keys: the subprocesses stop all the same.
  onSignal: () => runner.stopAll(),
})
const code = await app.done()
runner.stopAll()
process.exit(code)
