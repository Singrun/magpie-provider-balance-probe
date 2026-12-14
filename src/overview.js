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
    document.querySelector("main[data-overview]").replaceWith(updated);
  } catch {
    status.textContent = button.dataset.error;
  } finally {
    button.disabled = false;
  }
});`
const syncScriptHash = createHash("sha256").update(syncScript).digest("base64")
const styles = `
  :root { color-scheme: light dark; font: 14px system-ui, sans-serif; }
  body { margin: 0; padding: 24px 18px; }
  main { max-width: 860px; margin: auto; }
  header, nav, ul { display: flex; flex-wrap: wrap; gap: 8px 14px; }
  header { align-items: baseline; justify-content: space-between; }
  h1 { margin: 0; } h2 { margin-top: 24px; }
  nav { margin: 18px 0; }
  a { color: LinkText; overflow-wrap: anywhere; }
  a[aria-current] { font-weight: 700; }
  ul { padding: 0; list-style: none; }
  li { overflow-wrap: anywhere; padding: 4px 8px; border: 1px solid GrayText; border-radius: 6px; }
  table { border-collapse: collapse; text-align: left; width: 100%; }
  th, td { padding: 8px 10px; border-bottom: 1px solid GrayText; overflow-wrap: anywhere; }
  .muted { color: GrayText; } .scroll { overflow-x: auto; }
  .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
  button { font: inherit; padding: 5px 10px; }
`
const html = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
const positive = value => Number.isFinite(value) && value > 0
const rate = value => `${Number(value.toFixed(6))}×`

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
  const p = providers.find(p => p.id === url.searchParams.get("provider"))
  let body = `<nav aria-label="${t("供应商", "Providers")}">${providers.map(v =>
    `<a href="${link(v.id)}"${v === p ? ' aria-current="page"' : ""}>${html(v.name || v.id)}</a>`).join("")}</nav>`
  if (!p) {
    body += `<p>${providers.length ? t("选择供应商查看模型和倍率。", "Select a provider to see its models and rates.") : t("暂无 API Key 供应商。", "No API key providers.")}</p>`
  } else {
    const [models, cache] = await Promise.all([
      p.off ? [] : enabledModels(),
      readFile(path.join(directory, "key-rates.json"), "utf8").then(JSON.parse).catch(() => ({})),
    ])
    const prefix = `${p.id}/`
    const ids = models ? models.filter(m => m.startsWith(prefix)).map(m => m.slice(prefix.length)) : p.noModels ? [] : p.models || []
    const explain = r => {
      switch (r.source) {
        case "key": return `${rate(r.base)} · ${t("Key 专属价格倍率", "Key price rate")}`
        case "relay": return `${rate(r.group)} × ${r.topUp} × ${r.factor} = ${rate(r.base)}`
        case "provider": return `${rate(r.base)} · ${t("供应商价格倍率", "Provider price rate")}`
        default: return `1× · ${t("默认官方价", "Default list price")}`
      }
    }
    const rows = keysOf(p).map(k => {
      const r = rateOf(p, k.ref, cache?.[`${p.id} ${k.ref}`])
      return `<tr><th scope="row">${html(k.label)}${k.off || p.off ? t("（已停用）", " (off)") : ""}</th><td>${r.group === null ? "—" : rate(r.group)}</td><td>${explain(r)}</td></tr>`
    }).join("")
    const sync = token && canSyncRates(p) ? `<button type="button" data-sync="${token}"
      data-loading="${t("正在读取并保存倍率…", "Reading and saving rates…")}"
      data-busy="${t("已有同步正在执行，请稍后重试。", "A sync is already running. Try again shortly.")}"
      data-error="${t("同步未完成。请刷新查看已保存的倍率，再重试。", "Sync did not complete. Refresh to check saved rates before retrying.")}">
      ${t("同步倍率", "Sync rates")}</button>` : ""
    const status = synced === undefined ? "" : t(`已同步 ${synced} 把 Key 的倍率。`, `Synced rates for ${synced} ${synced === 1 ? "Key" : "Keys"}.`)
    body += `<h2>${html(p.name || p.id)} <small class="muted">${html(p.id)}</small></h2>
      <div class="actions"><a href="${link(p.id)}">${t("刷新", "Refresh")}</a>${sync}<span id="sync-status" role="status">${status}</span></div>
      <h2>${t("计费倍率", "Price rates")}</h2>
      <div class="scroll"><table><thead><tr><th scope="col">Key</th><th scope="col">${t("Magpie 读取的分组倍率", "Group rate read by Magpie")}</th><th scope="col">${t("基础估价与来源", "Base estimate and source")}</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted">${t("同步后的数值以「Key 专属价格倍率」显示。模型单价覆盖、适用的接口或时段规则可能另行影响费用。", "Synced values appear as the Key price rate. Model price overrides and applicable endpoint or time rules may affect the estimate.")}</p>
      <h2>${models ? t("网关显示的启用模型", "Models exposed by the gateway") : t("已配置模型（网关未确认）", "Configured models (gateway unverified)")}</h2>
      ${ids.length ? `<ul>${ids.map(id => `<li>${html(id)}</li>`).join("")}</ul>` : `<p>${t("暂无模型可列出。", "No models to list.")}</p>`}`
  }
  return `<!doctype html><html lang="${chinese ? "zh" : "en"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${styles}:root{color-scheme:${mode}}</style><main data-overview><header><h1>${title}</h1></header>${body}</main>${token ? `<script>${syncScript}</script>` : ""}</html>`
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
