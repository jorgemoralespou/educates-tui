# Recording the kubectl fixtures

The store and view tests replay `kubectl` output recorded from a live
Educates 4 cluster through the fake process runner. The recordings live in
`test/fixtures/<scenario>/`, and `scripts/capture-fixtures.ts` makes them.

## What a capture records

A capture runs the read-only commands the app runs, with `--context` for
the cluster you name:

1. `kubectl config get-contexts -o name` and `kubectl config current-context`.
2. A one-shot `kubectl get <resource> -o json` list of each resource.
3. `kubectl get <resource> --watch --output-watch-events -o json` for each
   resource, until the capture stops.
4. The same lists again, after the watches end.

The resources are the nine Educates resources the app watches, the Warning
Events of every namespace, and the pods of each namespace passed with
`--pods <namespace>[:<label selector>]`. With `--follow-sessions`, each
WorkshopSession that appears also gets the pods of its session namespace and
its workshop pod in the environment namespace watched.

Each scenario directory holds:

- `<id>.out`: one command's stdout, as kubectl printed it. Lists are
  indented JSON; kubectl 1.37 prints each watch event as one line of compact
  JSON.
- `manifest.json`: each command's arguments without `--context`, its output
  file, its exit code, signal and stderr, and `endedByCapture`, true for a
  watch the capture stopped itself, whose exit code 1 is not a real failure.
  A `note` says how the scenario was made.
- `timeline.jsonl`: one line per watch event, in arrival order, with the
  milliseconds since the capture started, the command's id and the event's
  index in its output.

The script refuses any command but `kubectl get` and `kubectl config` reads,
and any that names Secrets. It replaces the values of `password`, `token`
and client-secret keys with `REDACTED`, and the value of any env entry
whose name contains SECRET, PASSWORD, TOKEN or API_KEY, in plain JSON and
inside escaped JSON annotations, since WorkshopSessions and
WorkshopEnvironments carry generated credentials in their specs and pods
carry them in their env.

## Recording a scenario

```sh
npm run capture-fixtures -- --context kind-educates --scenario healthy-install \
  --duration 20 --pods solo-io-ui --pods solo-io-w01
```

Without `--duration`, a capture runs until Ctrl-C. To stop one running in
the background, send SIGTERM to the real Node process: under Volta, `node` is
a shim that doesn't pass SIGTERM on, so `kill $!` stops only the shim and
leaves the capture running. `pgrep -f "scenario <name>"` lists both pids;
the real Node is the shim's child.

Before committing new recordings, scan them:

```sh
betterleaks dir test/fixtures
```

`.betterleaksignore` lists the one expected finding, the fake password of
the hand-made admin credentials Secret.

## The scenarios

Each scenario's `note` in its manifest says how it was made.

| Scenario | What it holds |
|---|---|
| `healthy-install` | A Ready install with one portal, its environments and workshops, no sessions. |
| `session-lifecycle` | One on-demand session going `Allocating`, `Allocated` and deleted, with its allocation, its workshop pod and an unrelated pod Warning Event. |
| `throwaway-environments` | An environment with no portal, running, and one whose workshop doesn't exist, `Pending`. |
| `failing-environment` | The same environment turning `Failed` after 300 seconds, then both deleted. |
| `installer-condition-flip` | LookupService going `Installing` with `Ready` `False`, then back to `Ready`. |
| `failing-watch` | kubectl failing to reach the API server. |
| `no-educates-install` | kubectl's error for a resource type the server doesn't have. |

`hand-made/training-portal-admin-credentials.json` is not recorded: it is
an admin credentials Secret with fake values, since a capture never reads
Secrets.

## Playing a scenario in a test

`playScenario(runner, "<scenario>")`, from `src/runner/scenario.ts`, scripts
a fake runner with a recording. Each command line is the one the app runs,
with `--context <name>` after `kubectl` for every call but the config
reads. The config reads and the lists return what was recorded before the
watches started; a command that failed by itself, such as every command of
`failing-watch`, fails with its recorded stderr and exit code; and each
watch the capture ended answers on cue.

```ts
const runner = createFakeRunner()
const scenario = playScenario(runner, "session-lifecycle")
startSources({ runner, context: scenario.context, store })
await flush() // the lists end and the watches start
scenario.releaseThrough((document) => document.value.object.status?.educates?.phase === "Allocated")
scenario.release() // the rest, in the order the capture saw them
```

`release` and `releaseThrough` deliver the recorded watch documents in
arrival order, each to its watch, and drop those of watches the app isn't
running. `print` sends a hand-made document on a watch, and `cue` gives a
watch's cue, to print raw text on it, end it cleanly, fail it, or `kill` it
as a signal from outside does, with no exit code. A list after a reconnect
has the same command line as the first, so a test that needs one scripts
it with `runner.on(...)`.

Two helpers script kubectl's recorded failures on any command line.
`recordedFailure(scenario, id)` gives the stderr and exit code of a
recorded command that failed by itself, such as
`recordedFailure("failing-watch", "watch.trainingportals")` for a server
kubectl can't reach. `notInstalled(resource)` gives kubectl's error for a
resource type the server doesn't have, naming `resource`: the
`no-educates-install` recording asked for a group that doesn't exist, and
the helper puts the resource's own name and group in its place.

```ts
const lost = recordedFailure("failing-watch", "watch.trainingportals")
scenario.cue("watch.trainingportals").fail(lost.stderr, lost.code)

const missing = notInstalled("educatesclusterconfigs.config.educates.dev")
runner.on(scenario.line(["get", "educatesclusterconfigs.config.educates.dev", "-o", "json"]))
  .fails(missing.stderr, missing.code)
```

Playing another scenario on the same runner scripts its command lines over
the first's, which is how a test makes an install appear later: the next
retry finds the new recording. The sources' retries wait on `setTimeout`,
so those tests mock it and `Date` with
`mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })` and move
the clock with `mock.timers.tick(ms)`, then `await flush()`. Leaving
`setImmediate` out of the mocked APIs keeps `flush()` working.

Every recording was made on `kind-educates`. A third argument plays a
scenario as another context's: `playScenario(runner, "throwaway-environments",
"solo-01")` scripts its command lines with `--context solo-01`, so a context
switch test has a second cluster on the same runner. The recorded
`kubectl config get-contexts -o name` lists `kind-educates` and `solo-01`.
The fake runner's `log` keeps every start and stop in the order they came,
as `start <line>` and `stop <line>`, which is how a test checks that the old
context's watches stop before any starts on the new one. A process the app
stops ends as kubectl does on SIGTERM, with exit code 1, and its exit says
the runner stopped it.
