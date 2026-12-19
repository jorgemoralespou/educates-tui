import { dump } from "js-yaml"
import { widthOf, wrap } from "tui"
import type { KubeObject } from "../sources/kube.ts"

/**
 * An object as YAML, every field of it but `metadata.managedFields`, laid out as `kubectl get -o
 * yaml` prints it: a sequence's items at their key's indentation, strings that need quotes in
 * double quotes, and no line folded.
 */
export function yamlOf(object: KubeObject): string {
  const { managedFields: _managedFields, ...metadata } = (object.metadata ?? {}) as { managedFields?: unknown }
  const shown = object.metadata ? { ...object, metadata } : object
  return dump(shown, { lineWidth: -1, noRefs: true, seqNoIndent: true, quoteStyle: "double" })
}

/**
 * The rows YAML takes at `columns` wide. A line wider than that wraps at its spaces, or at the
 * edge where it has none, and its rest goes two columns in from its own indentation.
 */
export function yamlRows(yaml: string, columns: number): string[] {
  const lines = (yaml.endsWith("\n") ? yaml.slice(0, -1) : yaml).split("\n")
  return lines.flatMap((line) => {
    if (widthOf(line) <= columns) {
      return [line]
    }
    const content = line.trimStart()
    const indent = " ".repeat(line.length - content.length)
    return wrap(content, columns - indent.length - 2).map((row, at) => (at === 0 ? indent : `${indent}  `) + row)
  })
}
