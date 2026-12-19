const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d
const OPEN_BRACKET = 0x5b
const CLOSE_BRACKET = 0x5d
const QUOTE = 0x22
const BACKSLASH = 0x5c

export interface DocumentSplitter {
  /** Takes the next piece of output, and passes on each document it completes. */
  push(chunk: string): void
}

/**
 * Splits a stream of JSON text into its top-level documents, wherever the pieces break: kubectl
 * prints a watch event as one line and a list over many, and a pipe cuts either anywhere. Text
 * between documents that doesn't start an object or an array is skipped.
 */
export function createDocumentSplitter(onDocument: (document: string) => void): DocumentSplitter {
  let pending = ""
  /** How far `pending` has been read. */
  let at = 0
  /** Where the document being read starts in `pending`, or -1 between documents. */
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false

  return {
    push: (chunk) => {
      pending += chunk
      for (; at < pending.length; at++) {
        const code = pending.charCodeAt(at)
        if (start < 0) {
          if (code === OPEN_BRACE || code === OPEN_BRACKET) {
            start = at
            depth = 1
          }
          continue
        }
        if (inString) {
          if (escaped) {
            escaped = false
          } else if (code === BACKSLASH) {
            escaped = true
          } else if (code === QUOTE) {
            inString = false
          }
        } else if (code === QUOTE) {
          inString = true
        } else if (code === OPEN_BRACE || code === OPEN_BRACKET) {
          depth++
        } else if (code === CLOSE_BRACE || code === CLOSE_BRACKET) {
          depth--
          if (depth === 0) {
            onDocument(pending.slice(start, at + 1))
            start = -1
          }
        }
      }
      // Keep only the document still being read.
      if (start < 0) {
        pending = ""
        at = 0
      } else if (start > 0) {
        pending = pending.slice(start)
        at -= start
        start = 0
      }
    },
  }
}
