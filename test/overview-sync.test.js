import { test, expect } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { keysOf } from "../src/rates.js"
import { overviewHandler } from "../src/overview.js"

test("only a deliberate POST from the overview syncs the selected provider and re-reads the saved rate", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "overview-sync-"))
  try {
    const p = { id: "relay", name: "Relay", key: "fixture-key", keyName: "private label", off: false,
      chat: "https://relay.example/v1", balanceURL: "https://relay.example/v1/usage", topUpRate: 0.07 }
    const b = { ...p, id: "disabled", off: true }
    const file = path.join(directory, "providers.json")
    const save = () => writeFile(file, JSON.stringify({ providers: [p, b] }))
    await save()
    let calls = 0
    const handler = overviewHandler(directory, async options => {
      calls++
      expect(options).toEqual({ directory, ids: ["relay"], apply: true })
      p.keyPriceRates = { [keysOf(p)[0].ref]: 0.28 }
      await save()
      return { results: [{ rate: 0.28 }] }
    })
    const base = "http://127.0.0.1:3497"
    const render = id => handler(new Request(`${base}/?provider=${id}&lang=zh`)).then(r => r.text())
    const page = await render("relay")
    const token = page.match(/data-sync="([a-f0-9]+)"/)?.[1]
    expect(token).toBeTruthy()
    expect(page).not.toContain(p.key)
    expect(page).not.toContain(p.keyName)
    expect(page).toContain("<code>https://relay.example</code>")
    expect(page).toContain("<details open>")
    expect(page).toContain("<details>")
    expect(await render("disabled")).not.toContain("data-sync=")
    const defaultPage = await handler(new Request(`${base}/?lang=zh`)).then(r => r.text())
    expect(defaultPage).toContain('data-provider="relay"')
    const post = (body, origin) => handler(new Request(`${base}/sync-rates?provider=relay&lang=zh`, {
      method: "POST", body, headers: { Origin: origin },
    }))
    expect((await post("invalid", "null")).status).toBe(403)
    expect((await post(token, "https://elsewhere.example")).status).toBe(403)
    expect(calls).toBe(0)
    const response = await post(token, "null")
    expect(response.status).toBe(200)
    const updated = await response.text()
    expect(updated).toContain("倍率已同步。")
    expect(updated).toContain('<dd class="value">0.28×</dd>')
    expect(calls).toBe(1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
