import path from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { activeKeys, billingOrigins, isOff, readProviders, relayOrigin, rateQueryTarget, queryRelayRates } from "./rates.js"
import { readLimitedText } from "./detector.js"
import { autoConfigureProviders, balanceRepairTarget } from "./configurator.js"

const defaultPort = 3497
const syncScript = `
document.addEventListener("click", async event => {
  const link = event.target.closest("a[data-overview-link]");
  if (link) {
    const roster = new URLSearchParams(location.search).get("roster");
    if (roster === null) return;
    const next = new URL(link.href);
    next.searchParams.set("roster", roster);
    link.href = next.href;
    return;
  }
  const button = event.target.closest("button[data-action]");
  if (!button || button.disabled) return;
  button.disabled = true;
  const status = document.querySelector("#action-status");
  status.textContent = button.dataset.loading;
  try {
    const endpoint = new URL(button.dataset.action + location.search, location.href);
    endpoint.searchParams.set("provider", button.dataset.provider);
    const response = await fetch(endpoint, {method: "POST", credentials: "omit",
      headers: {"Content-Type": "text/plain;charset=UTF-8"}, body: button.dataset.token});
    if (!response.ok) {
      if (response.status === 409) status.textContent = button.dataset.busy;
      else throw new Error("sync failed");
      return;
    }
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const updated = doc.querySelector("main[data-overview]");
    if (!updated) throw new Error("missing overview");
    const current = document.querySelector("main[data-overview]");
    const scroll = current.querySelector("nav").scrollTop;
    current.replaceWith(updated);
    updated.querySelector("nav").scrollTop = scroll;
    updated.querySelector("button[data-action='" + button.dataset.action + "']")?.focus({ preventScroll: true });
  } catch {
    status.textContent = button.dataset.error;
  } finally {
    button.disabled = false;
  }
});`
const syncScriptHash = createHash("sha256").update(syncScript).digest("base64")
const styles = `
  :root {
    color-scheme: light dark; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    --bg: #f5f7f8; --card: #fff; --ink: #1b292d; --sub: #53646a; --line: #dbe3e5;
    --accent: #135e52; --accent-ink: #fff; --selected: #e3f1ed; --idle: #edf0f2;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) { --bg: #171d20; --card: #20292d; --ink: #edf3f3; --sub: #adbcc0; --line: #38474b; --accent: #91d7c3; --accent-ink: #14332a; --selected: #284039; --idle: #313b40; }
  }
  :root[data-theme="dark"] { color-scheme: dark; --bg: #171d20; --card: #20292d; --ink: #edf3f3; --sub: #adbcc0; --line: #38474b; --accent: #91d7c3; --accent-ink: #14332a; --selected: #284039; --idle: #313b40; }
  :root[data-theme="light"] { color-scheme: light; }
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; padding: clamp(12px, 3vw, 30px); background: var(--bg); color: var(--ink); }
  main { max-width: 1080px; margin: auto; display: grid; grid-template-columns: minmax(168px, 220px) minmax(0, 1fr); gap: 16px; align-items: start; }
  nav, .panel { min-width: 0; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
  nav { padding: 12px; max-height: calc(100vh - 60px); overflow: auto; }
  details + details { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); }
  summary { padding: 4px 6px 7px; cursor: pointer; font-size: 12px; font-weight: 700; color: var(--sub); }
  summary .count { float: right; font-variant-numeric: tabular-nums; }
  .provider-link { display: block; padding: 6px 8px; border-radius: 6px; color: var(--ink); text-decoration: none; overflow-wrap: anywhere; }
  .provider-link:hover { background: var(--idle); }
  .provider-link[aria-current] { background: var(--selected); color: var(--accent); font-weight: 650; }
  .panel { padding: clamp(14px, 3vw, 25px); }
  h1, h2, p, ul, dl, dd { margin: 0; }
  h1 { font-size: clamp(21px, 4vw, 27px); line-height: 1.25; overflow-wrap: anywhere; }
  h2 { font-size: 14px; margin-bottom: 10px; }
  a { color: var(--accent); text-underline-offset: 3px; }
  .heading, .actions { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }
  .actions { justify-content: flex-start; margin-top: 16px; }
  .state { background: var(--selected); color: var(--accent); padding: 2px 8px; border-radius: 20px; font-size: 12px; white-space: nowrap; }
  .state.off { background: var(--idle); color: var(--sub); }
  .address, .muted, #action-status { color: var(--sub); font-size: 12px; }
  .address { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0 10px; margin-top: 10px; }
  .address code, .models { overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .section { border-top: 1px solid var(--line); padding-top: 16px; margin-top: 16px; }
  .rate-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 172px), 1fr)); gap: 8px; }
  .rate-card { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .value { font-size: 22px; font-variant-numeric: tabular-nums; font-weight: 700; line-height: 1.25; }
  .note { margin-top: 8px; }
  .key-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; margin-bottom: 4px; }
  .rate-state { color: var(--sub); background: var(--idle); padding: 1px 7px; border-radius: 5px; font-size: 12px; }
  .key-result + .key-result { border-top: 1px solid var(--line); margin-top: 12px; padding-top: 12px; }
  .key-result p + p, .key-result .models { margin-top: 6px; }
  .model-rates { margin-top: 6px; }
  .model-rates summary { width: fit-content; padding: 0; }
  .models { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); list-style: none; padding: 0; gap: 6px; font-size: 12px; }
  .models li { padding: 5px 8px; border-radius: 5px; background: var(--idle); }
  button { border: 0; background: var(--accent); color: var(--accent-ink); font: inherit; font-weight: 650; padding: 6px 12px; border-radius: 6px; cursor: pointer; }
  button:disabled { opacity: .65; cursor: wait; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (max-width: 620px) {
    main { grid-template-columns: minmax(0, 1fr); gap: 10px; }
    nav { max-height: 200px; }
  }
`
const html = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
const positive = value => Number.isFinite(value) && value > 0
const rate = value => `${Number(value.toFixed(6))}×`

function urlOrigin(value) {
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) ? url.origin : ""
  } catch { return "" }
}

function baseURLOf(p) {
  return [p.chat, p.responses, p.anthropic, p.gemini, p.decide, p.mediaURL].map(urlOrigin).find(Boolean) || ""
}

function rosterOf(url) {
  try {
    const roster = JSON.parse(url.searchParams.get("roster"))
    if (Array.isArray(roster)) return roster.filter(p => typeof p?.id === "string" && p.id && typeof p.name === "string")
  } catch { /* The local configuration is the fallback. */ }
  return null
}

export function rateOf(p, ref, reading) {
  const known = reading?.known === true && typeof reading.origin === "string" &&
    reading.origin === relayOrigin(p) && Number.isFinite(reading.rate) && reading.rate >= 0
  const group = known ? reading.rate : null
  const own = p.keyPriceRates?.[ref]
  const factor = positive(p.keyRateFactors?.[ref]) ? p.keyRateFactors[ref] : 1
  if (positive(own)) return { group, own, base: own, source: "key" }
  if (group !== null && positive(p.topUpRate)) {
    return { group, topUp: p.topUpRate, factor, base: group * p.topUpRate * factor, source: "relay" }
  }
  return { group, base: positive(p.priceRate) ? p.priceRate : 1, source: positive(p.priceRate) ? "provider" : "default" }
}

async function enabledModels() {
  try {
    // The gateway is local; its model list applies Magpie’s selection rules.
    const address = new URL(`http://${process.env.MAGPIE_ADDR || "127.0.0.1:3425"}`)
    if (!["127.0.0.1", "[::1]", "localhost"].includes(address.hostname) || address.username || address.password) return null
    const response = await fetch(new URL("/v1/models", address), { redirect: "error", signal: AbortSignal.timeout(2500) })
    if (!response.ok) { await response.body?.cancel(); return null }
    const { data } = await response.json()
    return Array.isArray(data) ? data.flatMap(m => typeof m?.id === "string" ? [m.id] : []) : null
  } catch {
    return null
  }
}

export async function overviewPage(directory, url, { token, outcome, httpStatus, online = [] } = {}) {
  const chinese = url.searchParams.get("lang")?.startsWith("zh")
  const t = (zh, en) => chinese ? zh : en
  const title = t("供应商速览", "Provider overview")
  const theme = url.searchParams.get("theme")
  const mode = ["light", "dark"].includes(theme) ? theme : "light dark"
  const link = id => `?${html(new URLSearchParams({ provider: id, lang: chinese ? "zh" : "en", theme: mode }))}`
  const [stored, models] = await Promise.all([readProviders(directory), enabledModels()])
  const known = billingOrigins(stored)
  const roster = rosterOf(url)
  const settings = new Map(stored.filter(p => p?.id).map(p => [p.id, p]))
  const providers = roster
    ? roster.map(({ id, name }) => ({ ...settings.get(id), id, name }))
    : [...settings.values()].filter(p => !p.hidden && (baseURLOf(p) || p.key || p.account || models?.some(m => m.startsWith(`${p.id}/`))))
  const active = providers.filter(p => !isOff(p))
  const inactive = providers.filter(p => isOff(p))
  const p = providers.find(p => p.id === url.searchParams.get("provider")) || active[0] || inactive[0]
  const group = (list, label, open) => `<details${open ? " open" : ""}>
    <summary>${label} <span class="count">${list.length}</span></summary>
    ${list.length ? list.map(v => `<a class="provider-link" data-overview-link href="${link(v.id)}"${v === p ? ' aria-current="page"' : ""}>${html(v.name || v.id)}</a>`).join("")
      : `<p class="muted">${t("无供应商", "No providers")}</p>`}
    </details>`
  const nav = `<nav aria-label="${t("供应商", "Providers")}">${group(active, t("启用", "Enabled"), true)}
    ${group(inactive, t("停用", "Disabled"), isOff(p))}</nav>`
  let body
  if (!p) {
    body = `<h1>${title}</h1><p class="muted note">${t("暂无供应商。", "No providers.")}</p>`
  } else {
    const off = isOff(p)
    const cache = await readFile(path.join(directory, "key-rates.json"), "utf8").then(JSON.parse).catch(() => ({}))
    const prefix = `${p.id}/`
    const ids = off ? [] : models ? models.filter(m => m.startsWith(prefix)).map(m => m.slice(prefix.length)) : p.noModels ? [] : p.models || []
    const keys = activeKeys(p)
    const showSlots = keys.length > 1
    const slotLabel = slot => t(`第 ${slot} 把 Key`, `Key ${slot}`)
    const cards = keys.map(k => {
      const r = rateOf(p, k.ref, cache?.[`${p.id} ${k.ref}`])
      const label = {
        key: t("Magpie 已保存的专属倍率", "Dedicated rate saved in Magpie"),
        relay: `${r.group} × ${r.topUp} × ${r.factor}`,
        provider: t("供应商价格倍率", "Provider price rate"),
        default: t("默认官方价", "Default list price"),
      }[r.source]
      return `<div class="rate-card"><dt class="muted">${showSlots ? `${slotLabel(k.slot)} · ` : ""}${label}</dt><dd class="value">${rate(r.base)}</dd></div>`
    }).join("")
    const target = rateQueryTarget(p, known)
    const action = (id, label, loading, error) => `<button type="button" data-action="${id}" data-token="${token}" data-provider="${html(p.id)}"
      data-loading="${loading}"
      data-busy="${t("已有操作正在执行，请稍后重试。", "Another action is running. Try again shortly.")}"
      data-error="${error}">${label}</button>`
    const query = token && target.origin ? action("query-rates", t("查询在线倍率", "Check online rates"),
      t("正在读取站点倍率…", "Reading rates from the relay…"),
      t("未能读取站点倍率。", "Could not read online rates.")) : ""
    const lookupNote = {
      off: "",
      "no-key": t("没有可用于在线倍率查询的 API Key。", "No active API key for rate lookup."),
      auth: t("使用自定义认证，暂不支持查询在线倍率。", "Online rate lookup does not support this provider’s custom authentication."),
      unknown: t("尚未识别本站的在线倍率接口。", "No supported online rate endpoint is known for this provider."),
    }[target.reason]
    const onlineRows = online.filter(row => row.id === p.id)
    const rateStates = {
      uniform: t("已确认统一", "Confirmed uniform"),
      "by-model": t("按模型变化", "Varies by model"),
      "by-time": t("按时段变化", "Varies by time"),
      "model-and-time": t("按模型和时段变化", "Varies by model and time"),
      "group-only": t("仅查到分组倍率", "Group multiplier only"),
      "partial-models": t("模型覆盖范围未确认", "Model coverage unverified"),
      failed: t("查询失败", "Lookup failed"),
    }
    const reported = onlineRows.length ? `<section class="section"><h2>${t("站点在线倍率", "Online relay rates")}</h2>
      ${onlineRows.map(row => {
        const heading = `<div class="key-heading">${keys.length > 1 ? `<strong>${slotLabel(row.slot)}</strong>` : ""}
          <span class="rate-state">${rateStates[row.status]}</span></div>`
        const code = row.error?.match(/^HTTP (\d{3})$/)?.[1]
        if (row.error) {
          const reason = code ? `HTTP ${code}`
            : row.error === "Billing query timed out" ? t("站点响应超时", "Relay timed out")
            : t("未收到可识别的倍率数据", "No supported rate data received")
          return `<div class="key-result">${heading}<p class="muted">${reason}</p></div>`
        }
        const models = row.models.length ? `<ul class="models">${row.models.map(({ model, rate }) => `<li><code>${html(model)}</code> · ${rate}×</li>`).join("")}</ul>` : ""
        return `<div class="key-result">${heading}
          ${row.status === "uniform" ? `<p>${t("全部模型", "All models")}：<strong>${row.uniformRate}×</strong></p>` : ""}
          ${row.groupRate !== null && row.groupRate !== row.uniformRate ? `<p>${t("分组倍率", "Group multiplier")}：${row.groupRate}×</p>` : ""}
          ${row.status === "group-only" ? `<p class="muted">${t("未提供逐模型倍率，无法确认适用于全部模型。", "Per-model rates were not provided; coverage is unverified.")}</p>` : ""}
          ${models && (row.status === "uniform" || row.models.length > 6)
            ? `<details class="model-rates"><summary>${t("逐模型明细", "Model details")} · ${row.models.length}</summary>${models}</details>` : models}
          </div>`
      }).join("")}
      </section>` : ""
    const status = {
      queried: t("已读取倍率，未更改 Magpie 配置。", "Online rates read. Magpie settings are unchanged."),
      partial: t("部分 Key 未能读取，请查看各自结果。", "Some keys could not be checked. See their results below."),
      failed: t("未能读取倍率，请查看查询结果。", "Could not read online rates. See the results below."),
      configured: t("余额配置已保存到当前供应商。", "Balance settings saved to this provider."),
      repaired: t("已修复当前供应商的余额配置。", "Balance settings repaired for this provider."),
      unchanged: t("当前余额接口已可用。", "The current balance endpoint works."),
      unsupported: [401, 403].includes(httpStatus)
        ? t(`站点余额接口拒绝当前节点（HTTP ${httpStatus}），配置未改动。`, `The balance endpoint denied this provider (HTTP ${httpStatus}). Settings are unchanged.`)
        : t("此节点未返回可用的余额数据，配置未改动。", "This provider did not return usable balance data. Settings are unchanged."),
      skipped: t("当前节点不支持自动修复，配置未改动。", "Automatic repair is unavailable. Settings are unchanged."),
      conflicted: t("配置已变化，本次未保存。", "Settings changed before saving. Nothing was saved."),
    }[outcome] || ""
    const address = baseURLOf(p)
    const balanceOrigin = urlOrigin(p.balanceURL)
    const method = String(p.balanceMethod || "").toUpperCase() === "POST" ? "POST" : "GET"
    const complete = Boolean(p.balanceURL && p.balancePath)
    const repairTarget = balanceRepairTarget(p)
    const balance = complete
      ? `${t("已配置", "Configured")}${balanceOrigin ? ` · ${method} <code>${html(balanceOrigin)}</code>` : ""}`
      : p.balanceURL ? t("配置不完整", "Incomplete") : t("未配置", "Not configured")
    const repair = token && !complete && !repairTarget ? action("repair-balance", t("修复余额配置", "Repair balance settings"),
      t("正在检查当前节点的余额接口…", "Checking this provider’s balance endpoint…"),
      t("余额配置未能保存。", "Could not save balance settings.")) : ""
    body = `<div class="heading"><h1>${html(p.name || p.id)}</h1><span class="state${off ? " off" : ""}">${off ? t("停用", "Disabled") : t("启用", "Enabled")}</span></div>
      <dl class="address"><dt>ID</dt><dd><code>${html(p.id)}</code></dd>
      ${address ? `<dt>${t("基础网址", "Base address")}</dt><dd><code>${html(address)}</code></dd>` : ""}
      <dt>${t("余额接口", "Balance endpoint")}</dt><dd>${balance}${!complete && repairTarget === "auth" ? ` · ${t("需按站点自定义认证配置", "Requires site-specific authentication")}` : ""}</dd></dl>
      <div class="actions">${query}${repair}<a data-overview-link href="${link(p.id)}">${t("刷新", "Refresh")}</a><span id="action-status" role="status">${status}</span></div>
      ${reported}
      <section class="section"><h2>${t("Magpie 当前估价倍率", "Current Magpie estimate rates")}</h2>
      ${cards ? `<dl class="rate-list">${cards}</dl>` : `<p class="muted">${t("暂无倍率。", "No rates to show.")}</p>`}
      ${lookupNote ? `<p class="muted note">${lookupNote}</p>` : cards ? `<p class="muted note">${t("模型自定义价格、接口或时段规则可能另行影响费用。", "Custom model prices and endpoint or time rules may affect the estimate.")}</p>` : ""}</section>
      <section class="section"><h2>${off || models ? t("启用模型", "Enabled models") : t("已配置模型（网关未确认）", "Configured models (gateway unverified)")} <span class="muted">· ${ids.length}</span></h2>
      ${ids.length ? `<ul class="models">${ids.map(id => `<li>${html(id)}</li>`).join("")}</ul>` : `<p class="muted">${off ? t("供应商已停用。", "Provider is disabled.") : t("暂无模型可列出。", "No models to list.")}</p>`}</section>`
  }
  return `<!doctype html><html lang="${chinese ? "zh" : "en"}" data-theme="${mode}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${styles}</style><main data-overview>${nav}<article class="panel">${body}</article></main>${token ? `<script>${syncScript}</script>` : ""}</html>`
}

export function overviewHandler(directory, lookup = queryRelayRates, repair = autoConfigureProviders) {
  // Sandboxed Magpie frames have an opaque origin. Require a token from
  // the read page before accepting a write, even if Origin is "null".
  const token = randomBytes(24).toString("hex")
  let syncing = false
  return async (req, server) => {
    const url = new URL(req.url)
    if (url.hostname !== "127.0.0.1") return new Response(null, { status: 404 })
    const headers = {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": `sandbox allow-scripts; default-src 'none'; script-src 'sha256-${syncScriptHash}'; connect-src 'self' ${url.origin}; style-src 'unsafe-inline'; frame-ancestors 'self' wails://localhost http://wails.localhost`,
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    }
    if (req.method === "GET" && url.pathname === "/") {
      try {
        return new Response(await overviewPage(directory, url, { token }), { headers })
      } catch {
        return new Response("Could not read the provider list.", { status: 503, headers })
      }
    }
    if (req.method !== "POST" || !["/query-rates", "/repair-balance"].includes(url.pathname)) return new Response(null, { status: 404 })
    if (![null, "null", url.origin].includes(req.headers.get("Origin")) ||
        await readLimitedText(req).catch(() => "") !== token) return new Response(null, { status: 403 })
    headers["Access-Control-Allow-Origin"] = "null"
    if (syncing) return new Response(null, { status: 409, headers })
    server?.timeout(req, 0)
    syncing = true
    try {
      const ids = [url.searchParams.get("provider")]
      let outcome, httpStatus, online
      if (url.pathname === "/query-rates") {
        const { results } = await lookup({ directory, ids })
        online = results
        const successes = results.filter(row => !row.error).length
        outcome = successes === 0 ? "failed" : successes === results.length ? "queried" : "partial"
      } else {
        const result = await repair({ customDir: directory, ids })
        if (!result.success) return new Response(null, { status: 503, headers })
        outcome = result.results[0]?.status
        httpStatus = result.results[0]?.httpStatus
      }
      return new Response(await overviewPage(directory, url, { token, outcome, httpStatus, online }), { headers })
    } catch {
      return new Response(null, { status: 503, headers })
    } finally {
      syncing = false
    }
  }
}

let server
export function startOverview(directory, configuredPort) {
  if (server || typeof Bun === "undefined") return
  const value = Number(configuredPort)
  const port = Number.isInteger(value) && value > 0 && value < 65536 ? value : defaultPort
  try {
    server = Bun.serve({ hostname: "127.0.0.1", port, fetch: overviewHandler(directory) })
    server.unref?.()
  } catch {
    console.warn(`[provider overview] Could not bind local port ${port}`)
  }
}
