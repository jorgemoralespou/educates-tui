import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { redact } from "./redact.ts"

describe("redact", () => {
  test("replaces the values of password, token and client-secret keys", () => {
    const text = JSON.stringify({ password: "fake-one", token: "fake-two", clientSecret: "fake-three" }) // betterleaks:allow
    assert.equal(redact(text), '{"password":"REDACTED","token":"REDACTED","clientSecret":"REDACTED"}')
  })

  test("replaces the value of an env entry whose name looks like a secret, as kubectl indents it", () => {
    const env = [
      { name: "PORTAL_CLIENT_SECRET", value: "fake-client-secret" },
      { name: "SERVICES_PASSWORD", value: "fake-services-password" },
      { name: "registry_token", value: "fake-registry-token" },
      { name: "Mock_Llm_Api_Key", value: "fake-llm-api-key" }, // betterleaks:allow
      { name: "WORKSHOP_NAME", value: "lab-a01" },
    ]
    const redacted = JSON.parse(redact(JSON.stringify({ env }, null, 4)))
    assert.deepEqual(redacted.env, [
      { name: "PORTAL_CLIENT_SECRET", value: "REDACTED" },
      { name: "SERVICES_PASSWORD", value: "REDACTED" },
      { name: "registry_token", value: "REDACTED" },
      { name: "Mock_Llm_Api_Key", value: "REDACTED" },
      { name: "WORKSHOP_NAME", value: "lab-a01" },
    ])
  })

  test("replaces it on a watch event's one compact line", () => {
    const line = JSON.stringify({ env: [{ name: "PORTAL_CLIENT_SECRET", value: "fake-client-secret" }] })
    assert.equal(redact(line), '{"env":[{"name":"PORTAL_CLIENT_SECRET","value":"REDACTED"}]}')
  })

  test("replaces it inside an escaped JSON string, as an annotation holds one", () => {
    const env = [
      { name: "PORTAL_CLIENT_SECRET", value: "fake-client-secret" },
      { name: "MOCK_LLM_API_KEY", value: "fake-llm-api-key" }, // betterleaks:allow
    ]
    const object = JSON.stringify({ metadata: { annotations: { applied: JSON.stringify({ env }) } } })
    const redacted = JSON.parse(redact(object))
    assert.deepEqual(JSON.parse(redacted.metadata.annotations.applied), {
      env: [
        { name: "PORTAL_CLIENT_SECRET", value: "REDACTED" },
        { name: "MOCK_LLM_API_KEY", value: "REDACTED" },
      ],
    })
  })

  test("leaves an env entry that names a Secret through valueFrom as it is", () => {
    const env = [{ name: "PORTAL_CLIENT_SECRET", valueFrom: { secretKeyRef: { name: "portal", key: "secret" } } }]
    const text = JSON.stringify({ env }, null, 4)
    assert.equal(redact(text), text)
  })
})
