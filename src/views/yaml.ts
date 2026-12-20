import { dump } from "js-yaml"
import { widthOf, wrap } from "tui"
import type { KubeObject } from "../sources/kube.ts"

/**
 * An object as YAML, every field of it but `metadata.managedFields`, laid out as `kubectl get -o
 * yaml` prints it: a sequence's items at their key's indentation, strings that need quotes in
 * double quotes, and no line folded.
 */
export function yamlOf(object: KubeObject): string {
  // Copied field by field: natively, a spread of a typed object can order its fields otherwise than
  // Node does (scriptc's SC6014), and the YAML keeps the object's own order.
  const shown: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(object)) {
    shown[key] = key === "metadata" && isObject(value) ? fieldsBut(value, "managedFields") : value
  }
  return dump(shown, { lineWidth: -1, noRefs: true, seqNoIndent: true, quoteStyle: "double" })
}

/** Objects as YAML documents, each as `yamlOf` gives it, with `---` between them. */
export function yamlOfAll(objects: readonly KubeObject[]): string {
  return objects.map(yamlOf).join("---\n")
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** An object's fields in their order, but the one named `left`. */
function fieldsBut(object: object, left: string) {
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(object)) {
    if (key !== left) {
      kept[key] = value
    }
  }
  return kept
}

/** The lines of YAML, without the empty one after its last line break. */
export function yamlLines(yaml: string): string[] {
  return (yaml.endsWith("\n") ? yaml.slice(0, -1) : yaml).split("\n")
}

/**
 * The rows YAML takes at `columns` wide. A line wider than that wraps at its spaces, or at the
 * edge where it has none, and its rest goes two columns in from its own indentation.
 */
export function yamlRows(yaml: string, columns: number): string[] {
  return yamlLines(yaml).flatMap((line) => {
    if (widthOf(line) <= columns) {
      return [line]
    }
    const content = line.trimStart()
    const indent = " ".repeat(line.length - content.length)
    return wrap(content, columns - indent.length - 2).map((row, at) => (at === 0 ? indent : `${indent}  `) + row)
  })
}
