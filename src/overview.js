import path from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { canSyncRates, readProviders, keysOf, relayOrigin, syncRelayRates } from "./rates.js"
import { readLimitedText } from "./detector.js"

const defaultPort = 3497
const syncScript = `
document.addEventListener("click", async event => {
  const button = event.target.closest("button[data-sync]");
  if (!button || button.disabled) return;
  button.disabled = true;
  const status = document.querySelector("#sync-status");
  status.textContent = button.dataset.loading;
  try {
    const endpoint = new URL("sync-rates" + location.search, location.href);
    endpoint.searchParams.set("provider", button.dataset.provider);
    const response = await fetch(endpoint, {method: "POST", credentials: "omit",
      headers: {"Content-Type": "text/plain;charset=UTF-8"}, body: button.dataset.sync});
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
    updated.querySelector("button[data-sync]")?.focus({ preventScroll: true });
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
  .address, .muted, #sync-status { color: var(--sub); font-size: 12px; }
  .address { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0 10px; margin-top: 10px; }
  .address code, .models { overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .section { border-top: 1px solid var(--line); padding-top: 16px; margin-top: 16px; }
  .rate-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 172px), 1fr)); gap: 8px; }
  .rate-card { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .value { font-size: 22px; font-variant-numeric: tabular-nums; font-weight: 700; line-height: 1.25; }
  .note { margin-top: 8px; }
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

function baseURLOf(p) {
  for (const value of [p.chat, p.responses, p.anthropic, p.gemini, p.baseURL]) {
    try {
      const url = new URL(value)
      if (!["http:", "https:"].includes(url.protocol)) continue
      // Display the host; query strings, path tokens and userinfo stay private.
      return url.origin
    } catch { /* next endpoint */ }
  }
  return ""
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

export async function overviewPage(directory, url, { token, synced } = {}) {
  const chinese = url.searchParams.get("lang")?.startsWith("zh")
  const t = (zh, en) => chinese ? zh : en
  const title = t("供应商速览", "Provider overview")
  const theme = url.searchParams.get("theme")
  const mode = ["light", "dark"].includes(theme) ? theme : "light dark"
  const link = id => `?${html(new URLSearchParams({ provider: id, lang: chinese ? "zh" : "en", theme: mode }))}`
  const providers = (await readProviders(directory)).filter(p => p?.id && p.key && !p.account && !p.hidden)
  const active = providers.filter(p => !p.off)
  const inactive = providers.filter(p => p.off)
  const p = providers.find(p => p.id === url.searchParams.get("provider")) || active[0] || inactive[0]
  const group = (list, label, open) => `<details${open ? " open" : ""}>
    <summary>${label} <span class="count">${list.length}</span></summary>
    ${list.length ? list.map(v => `<a class="provider-link" href="${link(v.id)}"${v === p ? ' aria-current="page"' : ""}>${html(v.name || v.id)}</a>`).join("")
      : `<p class="muted">${t("无供应商", "No providers")}</p>`}
    </details>`
  const nav = `<nav aria-label="${t("供应商", "Providers")}">${group(active, t("启用", "Enabled"), true)}
    ${group(inactive, t("停用", "Disabled"), Boolean(p?.off))}</nav>`
  let body
  if (!p) {
    body = `<h1>${title}</h1><p class="muted note">${t("暂无供应商。", "No providers.")}</p>`
  } else {
    const [models, cache] = await Promise.all([
      p.off ? [] : enabledModels(),
      readFile(path.join(directory, "key-rates.json"), "utf8").then(JSON.parse).catch(() => ({})),
    ])
    const prefix = `${p.id}/`
    const ids = models ? models.filter(m => m.startsWith(prefix)).map(m => m.slice(prefix.length)) : p.noModels ? [] : p.models || []
    const rates = keysOf(p).filter(k => !k.off).map(k => rateOf(p, k.ref, cache?.[`${p.id} ${k.ref}`]))
    const cards = [...new Set(rates.map(r => {
      const label = {
        key: t("专属价格倍率", "Dedicated price rate"),
        relay: `${r.group} × ${r.topUp} × ${r.factor}`,
        provider: t("供应商价格倍率", "Provider price rate"),
        default: t("默认官方价", "Default list price"),
      }[r.source]
      return `<div class="rate-card"><dt class="muted">${label}</dt><dd class="value">${rate(r.base)}</dd></div>`
    }))].join("")
    const sync = token && canSyncRates(p) ? `<button type="button" data-sync="${token}" data-provider="${html(p.id)}"
      data-loading="${t("正在读取并保存倍率…", "Reading and saving rates…")}"
      data-busy="${t("已有同步正在执行，请稍后重试。", "A sync is already running. Try again shortly.")}"
      data-error="${t("同步未完成。请刷新查看已保存的倍率，再重试。", "Sync did not complete. Refresh to check saved rates before retrying.")}">
      ${t("同步倍率", "Sync rates")}</button>` : ""
    const status = synced === undefined ? "" : t("倍率已同步。", "Rates synced.")
    const address = baseURLOf(p)
    body = `<div class="heading"><h1>${html(p.name || p.id)}</h1><span class="state${p.off ? " off" : ""}">${p.off ? t("停用", "Disabled") : t("启用", "Enabled")}</span></div>
      <dl class="address"><dt>ID</dt><dd><code>${html(p.id)}</code></dd>
      ${address ? `<dt>${t("基础网址", "Base address")}</dt><dd><code>${html(address)}</code></dd>` : ""}</dl>
      <div class="actions">${sync}<a href="${link(p.id)}">${t("刷新", "Refresh")}</a><span id="sync-status" role="status">${status}</span></div>
      <section class="section"><h2>${t("基础计费倍率", "Base price rates")}</h2>
      ${cards ? `<dl class="rate-list">${cards}</dl>` : `<p class="muted">${t("暂无倍率。", "No rates to show.")}</p>`}
      ${cards ? `<p class="muted note">${t("模型自定义价格、接口或时段规则可能另行影响费用。", "Custom model prices and endpoint or time rules may affect the estimate.")}</p>` : ""}</section>
      <section class="section"><h2>${models ? t("启用模型", "Enabled models") : t("已配置模型（网关未确认）", "Configured models (gateway unverified)")} <span class="muted">· ${ids.length}</span></h2>
      ${ids.length ? `<ul class="models">${ids.map(id => `<li>${html(id)}</li>`).join("")}</ul>` : `<p class="muted">${p.off ? t("供应商已停用。", "Provider is disabled.") : t("暂无模型可列出。", "No models to list.")}</p>`}</section>`
  }
  return `<!doctype html><html lang="${chinese ? "zh" : "en"}" data-theme="${mode}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${styles}</style><main data-overview>${nav}<article class="panel">${body}</article></main>${token ? `<script>${syncScript}</script>` : ""}</html>`
}

export function overviewHandler(directory, sync = syncRelayRates) {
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
    if (req.method !== "POST" || url.pathname !== "/sync-rates") return new Response(null, { status: 404 })
    if (![null, "null", url.origin].includes(req.headers.get("Origin")) ||
        await readLimitedText(req).catch(() => "") !== token) return new Response(null, { status: 403 })
    headers["Access-Control-Allow-Origin"] = "null"
    if (syncing) return new Response(null, { status: 409, headers })
    server?.timeout(req, 0)
    syncing = true
    try {
      const { results } = await sync({ directory, ids: [url.searchParams.get("provider")], apply: true })
      // Re-read the provider file after the native CLI saves it.
      return new Response(await overviewPage(directory, url, { token, synced: results.length }), { headers })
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
