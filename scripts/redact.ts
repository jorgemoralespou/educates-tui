/** How the capture keeps credentials out of the fixtures it writes. */

const SECRET_KEYS = "password|token|client[-_]?secret|clientSecret"

/** An env entry whose name looks like a secret, then its plain value, as kubectl prints both. */
const SECRET_ENV = /("name"\s*:\s*"[^"\\]*(?:secret|password|token|api_key)[^"\\]*"\s*,\s*"value"\s*:\s*)"(?:[^"\\]|\\.)*"/gi

/** The same entry inside an escaped JSON string, such as an annotation. */
const ESCAPED_SECRET_ENV =
  /(\\"name\\"\s*:\s*\\"[^"\\]*(?:secret|password|token|api_key)[^"\\]*\\"\s*,\s*\\"value\\"\s*:\s*)\\"(?:(?!\\").)*\\"/gi

/**
 * Replaces the values of secret-looking keys, and of env entries whose name contains SECRET,
 * PASSWORD, TOKEN or API_KEY in any case, plain and inside escaped JSON strings. An env entry
 * that names a Secret through `valueFrom` holds no value to replace.
 */
export function redact(text: string): string {
  const plain = new RegExp(`("(?:${SECRET_KEYS})"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi")
  const escaped = new RegExp(`(\\\\"(?:${SECRET_KEYS})\\\\"\\s*:\\s*)\\\\"(?:(?!\\\\").)*\\\\"`, "gi")
  return text
    .replace(plain, '$1"REDACTED"')
    .replace(escaped, '$1\\"REDACTED\\"')
    .replace(SECRET_ENV, '$1"REDACTED"')
    .replace(ESCAPED_SECRET_ENV, '$1\\"REDACTED\\"')
}
