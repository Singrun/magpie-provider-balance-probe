import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { billingOrigins, readRelayRate, relayOrigin, rateQueryTarget, syncRelayRates } from "../src/rates.js"
import { rateOf } from "../src/overview.js"

const billing = {
  object: "sub2api.key_billing", schema_version: 1, billing_scope: "token",
  group_rate_multiplier: 0.5, resolved_rate_multiplier: 0.12,
  effective_rate_multiplier: 0.12, peak_rate_enabled: false,
}

test("reads the group coefficient and explicit model rates without treating either as a fixed Key rate", () => {
  expect(readRelayRate(billing)).toMatchObject({ groupRate: 0.12, models: [], status: "group-only" })
  expect(readRelayRate({ ...billing, peak_rate_enabled: true, effective_rate_multiplier: 0.9,
    model_rate_multipliers: { first: 0.1234, second: 0, invalid: "0.2", negative: -1 } }))
    .toMatchObject({ groupRate: 0.12, status: "model-and-time",
      models: [{ model: "first", rate: 0.1234 }, { model: "second", rate: 0 }] })
  expect(() => readRelayRate({ ...billing, object: "other" })).toThrow()
})

test("uniform status requires explicit complete fixed model coverage and a valid response", () => {
  const declared = { ...billing, model_rate_scope: "all_key_models_fixed",
    model_rate_multipliers: { first: 0.12, second: 0.12 } }
  expect(readRelayRate(declared)).toMatchObject({ status: "uniform", uniformRate: 0.12 })
  expect(readRelayRate({ ...declared, model_rate_scope: undefined }).status).toBe("partial-models")
  expect(readRelayRate({ ...declared, peak_rate_enabled: undefined }).status).toBe("partial-models")
  expect(readRelayRate({ ...declared, effective_rate_multiplier: 0.3 }).status).toBe("partial-models")
  expect(readRelayRate({ ...declared, model_rate_multipliers: { first: 0.12, second: null } }).status).toBe("partial-models")
  expect(readRelayRate({ ...declared, model_rate_multipliers: {} }).status).toBe("group-only")
})

test("uses only a relay's own HTTPS origin and explains the native rate precedence", () => {
  const p = { chat: "https://relay.example/v1", balanceURL: "https://relay.example/v1/usage",
    topUpRate: 0.07, priceRate: 0.8, keyRateFactors: { a: 2 }, keyPriceRates: { b: 0.28 } }
  expect(relayOrigin(p)).toBe("https://relay.example")
  expect(relayOrigin({ ...p, chat: "https://other.example/v1" })).toBeNull()
  const cached = { known: true, origin: "https://relay.example", rate: 0.5 }
  expect(rateOf(p, "a", cached)).toMatchObject({ base: 0.07, source: "relay" })
  expect(rateOf(p, "b", cached)).toMatchObject({ base: 0.28, source: "key" })
  expect(rateOf(p, "a", { ...cached, origin: "https://old.example" })).toMatchObject({ base: 0.8, source: "provider" })
  expect(rateOf({}, "a")).toMatchObject({ base: 1, source: "default" })
})

test("same-origin relay nodes can query rates without their own balance URL, regardless of the provider name", () => {
  const p = { key: "fixture", chat: "https://relay.example/v1" }
  const known = billingOrigins([{ ...p, balanceURL: "https://relay.example/v1/usage" }])
  expect(rateQueryTarget({ ...p, id: "renamed" }, known)).toEqual({ origin: "https://relay.example" })
  expect(rateQueryTarget({ ...p, chat: "https://other.relay.example/v1" }, known)).toEqual({ reason: "unknown" })
  expect(rateQueryTarget({ ...p, responses: "https://other.example/v1" }, known)).toEqual({ reason: "unknown" })
  expect(rateQueryTarget({ ...p, authHeader: "X-Key" }, known)).toEqual({ reason: "auth" })
})

test("even legacy apply calls cannot save an unverified uniform rate", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "readonly-rates-"))
  try {
    const file = path.join(directory, "providers.json")
    const before = JSON.stringify({ providers: [{
      id: "relay", key: "fixture-key", chat: "https://relay.example/v1",
      balanceURL: "https://relay.example/v1/usage", keyPriceRates: { existing: 0.6 },
    }] })
    await writeFile(file, before)
    const result = await syncRelayRates({ directory, ids: ["relay"], apply: true,
      fetchFn: () => Response.json({ ...billing, model_rate_multipliers: { first: 0.12, second: 0.12 } }) })
    expect(result).toEqual({ applied: false, reason: "read-only",
      results: [{ id: "relay", slot: 1, groupRate: 0.12, status: "partial-models", variesByModel: false, variesWithTime: false }] })
    expect(await readFile(file, "utf8")).toBe(before)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
