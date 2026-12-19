import { dump } from "js-yaml"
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
