import { test, expect } from "bun:test"
import { billingOrigins, readRelayRate, relayOrigin, syncTarget } from "../src/rates.js"
import { rateOf } from "../src/overview.js"

const billing = {
  object: "sub2api.key_billing", schema_version: 1, billing_scope: "token",
  group_rate_multiplier: 0.5, resolved_rate_multiplier: 0.12,
  effective_rate_multiplier: 0.12, peak_rate_enabled: false,
}

test("uses the rate resolved for this Key; never flattens peak rates or rounds unsupported rates", () => {
  expect(readRelayRate(billing)).toBe(0.12)
  expect(() => readRelayRate({ ...billing, peak_rate_enabled: true })).toThrow()
  expect(() => readRelayRate({ ...billing, resolved_rate_multiplier: 0.1234, effective_rate_multiplier: 0.1234 })).toThrow()
  expect(() => readRelayRate({ ...billing, object: "other" })).toThrow()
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

test("same-origin relay nodes can sync without a balance URL; model-priced relays cannot write a Key-wide rate", () => {
  const p = { key: "fixture", chat: "https://relay.example/v1" }
  const known = billingOrigins([{ ...p, balanceURL: "https://relay.example/v1/usage" }])
  expect(syncTarget(p, known)).toEqual({ origin: "https://relay.example" })
  expect(syncTarget({ ...p, chat: "https://other.relay.example/v1" }, known)).toEqual({ reason: "unknown" })
  expect(syncTarget({ ...p, responses: "https://other.example/v1" }, known)).toEqual({ reason: "unknown" })
  expect(syncTarget({ ...p, authHeader: "X-Key" }, known)).toEqual({ reason: "auth" })
  expect(syncTarget({ ...p, id: "renamed", chat: "https://api.iiiiitoken.com/v1",
    balanceURL: "https://api.iiiiitoken.com/v1/usage" }, known)).toEqual({ reason: "model-priced" })
})
