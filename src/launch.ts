import { type ProcessRunner, runToEnd } from "./runner/process-runner.ts"

/** What the command line asks for: to exit with some output, or to view a context. */
export type Launch =
  | { kind: "exit"; code: number; stdout: string; stderr: string }
  | { kind: "view"; context: string }

export const USAGE = `Usage: educates-tui [--context <name>]

A read-only terminal viewer of an Educates 4 cluster. It starts on the
current kube context and reads the cluster only through kubectl.

Options:
  --context <name>  View the cluster of this kube context instead.
  -h, --help        Show this message.
`

const KUBECTL_MISSING = "kubectl is not on the PATH. Install kubectl or add it to the PATH."

/** The context the command line names, the usage, or why the command line is wrong. */
type Arguments = { kind: "context"; context: string | undefined } | { kind: "help" } | { kind: "wrong"; reason: string }

function parse(argv: readonly string[]): Arguments {
  let context: string | undefined
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] ?? ""
    if (arg === "--help" || arg === "-h") {
      return { kind: "help" }
    }
    if (arg === "--context" || arg.startsWith("--context=")) {
      const value = arg === "--context" ? argv[++at] : arg.slice("--context=".length)
      if (!value) {
        return { kind: "wrong", reason: "--context takes the name of a kube context." }
      }
      context = value
    } else {
      return { kind: "wrong", reason: `unknown argument "${arg}".` }
    }
  }
  return { kind: "context", context }
}

function failure(message: string, code = 1): Launch {
  return { kind: "exit", code, stdout: "", stderr: `educates-tui: ${message}\n` }
}

/** kubectl's whole error message, its lines joined into one. */
function joinedLines(stderr: string) {
  return stderr.trim().replace(/\s*\n\s*/g, " ")
}

/** The kubeconfig's contexts, or why kubectl can't list them. */
export interface ContextList {
  /** The contexts, in the kubeconfig's order: none when kubectl can't list them. */
  contexts: string[]
  /** Why kubectl can't list them, as a sentence, or "" when it can. */
  error: string
}

/** Lists the kubeconfig's contexts with `kubectl config get-contexts -o name`. */
export async function listContexts(runner: ProcessRunner): Promise<ContextList> {
  const listed = await runToEnd(runner, "kubectl", ["config", "get-contexts", "-o", "name"])
  if (listed.notFound) {
    return { contexts: [], error: KUBECTL_MISSING }
  }
  if (listed.code !== 0) {
    return { contexts: [], error: `kubectl can't list the contexts (${joinedLines(listed.stderr)}).` }
  }
  return { contexts: listed.stdout.split("\n").map((name) => name.trim()).filter((name) => name !== ""), error: "" }
}

/** Reads the command line and resolves the context to view. */
export async function launch(argv: readonly string[], runner: ProcessRunner): Promise<Launch> {
  const parsed = parse(argv)
  if (parsed.kind === "help") {
    return { kind: "exit", code: 0, stdout: USAGE, stderr: "" }
  }
  if (parsed.kind === "wrong") {
    return failure(`${parsed.reason}\nRun educates-tui --help for the usage.`, 2)
  }
  let context = parsed.context
  if (context === undefined) {
    const current = await runToEnd(runner, "kubectl", ["config", "current-context"])
    if (current.notFound) {
      return failure(KUBECTL_MISSING)
    }
    if (current.code !== 0) {
      return failure(
        `kubectl can't give the current context (${joinedLines(current.stderr)}). Pass --context <name>.`,
      )
    }
    context = current.stdout.trim()
  }
  const { contexts, error } = await listContexts(runner)
  if (error !== "") {
    return failure(error)
  }
  if (!contexts.includes(context)) {
    const known = contexts.length > 0 ? `Its contexts: ${contexts.join(", ")}.` : "It has no contexts."
    return failure(`the kubeconfig has no context named "${context}". ${known}`)
  }
  return { kind: "view", context }
}
