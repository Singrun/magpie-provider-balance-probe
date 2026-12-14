import { test, expect } from "bun:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { readOverview } from "../src/overview.js"

test("matches the relay cache by provider, current key and origin; exports only the overview", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "magpie-overview-"))
  try {
    const [a, b, c] = ["fixture-private-key-a", "fixture-private-key-b", "fixture-private-key-c"]
    const token = ["fixture", "private", "token"].join("-")
    const ref = key => createHash("sha256").update(key).digest("hex").slice(0, 10)
    const file = path.join(dir, "providers.json")
    const fixture = JSON.stringify({ providers: [{
      id: "relay", name: "Relay", chat: "https://relay.example/v1", key: a,
      keys: [{ key: b, name: "Second", off: true }, { key: c, name: "Third" }],
      models: ["model-a"], topUpRate: 0.07, balanceToken: token,
      keyPriceRates: { [ref(b)]: 0.4 }, keyRateFactors: { [ref(a)]: 1.2 },
      endpointPriceRates: { responses: 0.2 },
    }] })
    await fs.writeFile(file, fixture)
    await fs.writeFile(path.join(dir, "key-rates.json"), JSON.stringify({
      [`relay ${ref(a)}`]: { known: true, rate: 0, origin: "https://relay.example" },
      [`relay ${ref(b)}`]: { known: true, rate: 0.28, origin: "https://relay.example" },
      [`relay ${ref(c)}`]: { known: true, rate: 0.7, origin: "https://old.example" },
    }))
    const result = await readOverview(file)
    const [p] = result.providers
    expect(p.models).toEqual(["model-a"])
    expect(p.endpointRates).toEqual({ responses: 0.2 })
    expect(p.keys.map(k => k.groupRate)).toEqual([0, 0.28, null])
    expect(p.keys[0].factor).toBe(1.2)
    expect(p.keys[1].priceRate).toBe(0.4)
    expect(p.keys[1].off).toBe(true)
    for (const value of [a, b, c, ref(a), token, "relay.example"]) {
      assert(!JSON.stringify(result).includes(value))
    }
    await fs.unlink(path.join(dir, "key-rates.json"))
    expect((await readOverview(file)).providers[0].keys.map(k => k.groupRate)).toEqual([null, null, null])
    expect(await fs.readFile(file, "utf8")).toBe(fixture)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
