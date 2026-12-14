import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { keysOf, queryRelayRates } from "../src/rates.js"
import { overviewHandler } from "../src/overview.js"

test("separates different Keys from different model rates within one Key, with isolated failures", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "overview-sync-"))
  try {
    const p = { id: "relay", name: "Relay", key: "fixture-key", keyName: "private label", off: false,
      chat: "https://relay.example/v1", balanceURL: "https://relay.example/v1/usage", topUpRate: 0.07,
      keys: [
        { key: "fixture-paused", off: true },
        { key: "fixture-denied" },
        { key: "fixture-second", name: "hidden second" },
        { key: "fixture-second" },
      ] }
    p.keyPriceRates = { [keysOf(p)[0].ref]: 0.28, [keysOf(p)[3].ref]: 0.28 }
    const b = { ...p, id: "disabled", name: "Disabled relay", off: true }
    const file = path.join(directory, "providers.json")
    const original = JSON.stringify({ providers: [p, b] })
    await writeFile(file, original)
    const calls = []
    const handler = overviewHandler(directory, options => queryRelayRates({ ...options, fetchFn: (_, request) => {
      const auth = request.headers.Authorization
      calls.push(auth)
      const data = { object: "sub2api.key_billing", schema_version: 1, billing_scope: "token", group_rate_multiplier: 0.2 }
      if (auth === "Bearer fixture-denied") return new Response(null, { status: 403 })
      if (auth === "Bearer fixture-second") return Response.json({ ...data, group_rate_multiplier: 0.3, model_rate_multipliers: { "model-a": 0.4, "<model-b>": 0.4 } })
      return Response.json({ ...data, model_rate_multipliers: { "model-a": 0.1, "<model-b>": 0.5 } })
    } }))
    const base = "http://127.0.0.1:3497"
    const render = id => handler(new Request(`${base}/?provider=${id}&lang=zh`)).then(r => r.text())
    const page = await render("relay")
    const token = page.match(/data-action="query-rates" data-token="([a-f0-9]+)"/)?.[1]
    expect(token).toBeTruthy()
    expect(page).not.toContain(p.key)
    expect(page).not.toContain(p.keyName)
    expect(page).toContain("<code>https://relay.example</code>")
    expect(page).toContain("<details open>")
    expect(page).toContain("<details>")
    expect(await render("disabled")).not.toContain('data-action="query-rates"')
    const defaultPage = await handler(new Request(`${base}/?lang=zh`)).then(r => r.text())
    expect(defaultPage).toContain('data-provider="relay"')
    const post = (body, origin) => handler(new Request(`${base}/query-rates?provider=relay&lang=zh`, {
      method: "POST", body, headers: { Origin: origin },
    }))
    expect((await post("invalid", "null")).status).toBe(403)
    expect((await post(token, "https://elsewhere.example")).status).toBe(403)
    expect(calls).toEqual([])
    const response = await post(token, "null")
    expect(response.status).toBe(200)
    const updated = await response.text()
    expect(updated).toContain("部分 Key 未能读取")
    const [first, third, fourth] = updated.split('<div class="key-result">').slice(1)
    expect(first).toContain("第 1 把 Key")
    expect(first).toContain("分组倍率：0.2×")
    expect(first).toContain("<code>model-a</code> · 0.1×")
    expect(first).toContain("<code>&lt;model-b&gt;</code> · 0.5×")
    expect(first).toContain("按模型变化")
    expect(third).toContain("第 3 把 Key")
    expect(third).toContain("查询失败")
    expect(third).toContain("HTTP 403")
    expect(fourth).toContain("第 4 把 Key")
    expect(fourth).toContain("分组倍率：0.3×")
    expect(fourth).toContain("<code>model-a</code> · 0.4×")
    expect(fourth).toContain("模型覆盖范围未确认")
    expect(updated.match(/<dd class="value">0\.28×<\/dd>/g)).toHaveLength(2)
    expect(updated).not.toMatch(/fixture-|private label|hidden second|第 2 把 Key|第 5 把 Key/)
    expect(calls).toEqual(["Bearer fixture-key", "Bearer fixture-denied", "Bearer fixture-second"])
    expect(await render("relay")).not.toContain("model-a")
    expect(await readFile(file, "utf8")).toBe(original)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("single-Key overview distinguishes uniform, group-only and time-dependent online rates", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "overview-single-rate-"))
  try {
    const file = path.join(directory, "providers.json")
    const original = JSON.stringify({ providers: [{
      id: "relay", key: "fixture-single", chat: "https://relay.example/v1",
      balanceURL: "https://relay.example/v1/usage", balancePath: "$remaining",
    }] })
    await writeFile(file, original)
    const data = { object: "sub2api.key_billing", schema_version: 1, billing_scope: "token",
      group_rate_multiplier: 0.2, peak_rate_enabled: false }
    const uniform = { ...data, model_rate_scope: "all_key_models_fixed",
      model_rate_multipliers: { "model-a": 0.2, "model-b": 0.2 } }
    const upstream = [data, uniform, { ...uniform, peak_rate_enabled: true }, {
      ...uniform, peak_rate_enabled: true, model_rate_multipliers: { "model-a": 0.2, "model-b": 0.4 },
    }]
    const handler = overviewHandler(directory, options => queryRelayRates({
      ...options, fetchFn: () => Response.json(upstream.shift()),
    }))
    const root = "http://127.0.0.1:3497"
    const query = "?lang=zh&provider=relay"
    const initial = await handler(new Request(`${root}/${query}`)).then(r => r.text())
    const token = initial.match(/data-action="query-rates" data-token="([a-f0-9]+)"/)?.[1]
    expect(token).toBeTruthy()
    for (const [status, detail] of [
      ["仅查到分组倍率", "分组倍率：0.2×"],
      ["已确认统一", "全部模型：<strong>0.2×</strong>"],
      ["按时段变化", "分组倍率：0.2×"],
      ["按模型和时段变化", "<code>model-b</code> · 0.4×"],
    ]) {
      const response = await handler(new Request(`${root}/query-rates${query}`, { method: "POST", body: token }))
      expect(response.status).toBe(200)
      const page = await response.text()
      expect(page).toContain(`<span class="rate-state">${status}</span>`)
      expect(page).toContain(detail)
      expect(page).not.toContain("第 1 把 Key")
    }
    expect(await readFile(file, "utf8")).toBe(original)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("uses the native roster and repairs only the selected node with its own Key", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "overview-balance-"))
  try {
    const { autoConfigureProviders } = await import("../src/configurator.js")
    const { readProviders } = await import("../src/rates.js")
    const base = "http://127.0.0.1:3497"
    const providers = [
      { id: "a", chat: "https://relay.example/v1", key: "fixture-a" },
      { id: "b", chat: "https://relay.example/v1", key: "fixture-b" },
      { id: "blocked", chat: "https://relay.example/v1", key: "fixture-blocked" },
      { id: "removed", name: "Old preference", models: ["old"], off: true },
      { id: "codex", off: true, offUntil: "2000-01-01T00:00:00Z" },
    ]
    await writeFile(path.join(directory, "providers.json"), JSON.stringify({ providers }))
    const roster = JSON.stringify([
      { id: "a", name: "Native A" }, { id: "b", name: "Native B" }, { id: "codex", name: "ChatGPT" },
      { id: "blocked", name: "Blocked relay" },
    ])
    const query = new URLSearchParams({ provider: "b", lang: "zh", roster })
    const calls = []
    const handler = overviewHandler(directory, undefined, opts => autoConfigureProviders({
      ...opts,
      fetchFn: (url, { headers }) => {
        calls.push({ host: new URL(url).hostname, auth: headers.Authorization })
        if (headers.Authorization === "Bearer fixture-blocked") return new Response(null, { status: 403 })
        return Response.json({ mode: "quota_limited", remaining: 8 })
      },
    }))
    const before = await handler(new Request(`${base}/?${query}`)).then(r => r.text())
    const token = before.match(/data-action="repair-balance" data-token="([a-f0-9]+)"/)?.[1]
    expect(token).toBeTruthy()
    expect(before).toContain("Native B")
    expect(before).toContain("ChatGPT")
    expect(before).toContain('启用 <span class="count">4</span>')
    expect(before).not.toContain("Old preference")
    expect(calls).toEqual([])
    const result = await handler(new Request(`${base}/repair-balance?${query}`, { method: "POST", body: token }))
    expect(result.status).toBe(200)
    expect(await result.text()).toContain("余额配置已保存到当前供应商。")
    expect(calls).toEqual([{ host: "relay.example", auth: "Bearer fixture-b" }])
    const [a, b] = await readProviders(directory)
    expect(a).toEqual(providers[0])
    expect(b).toMatchObject({ id: "b", balancePath: "$remaining", balanceMethod: "GET" })
    expect(b.keyPriceRates).toBeUndefined()
    query.set("provider", "blocked")
    const denied = await handler(new Request(`${base}/repair-balance?${query}`, { method: "POST", body: token }))
    expect(denied.status).toBe(200)
    expect(await denied.text()).toContain("站点余额接口拒绝当前节点（HTTP 403），配置未改动。")
    expect((await readProviders(directory))[2]).toEqual(providers[2])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
