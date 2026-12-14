import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { readLimitedText } from "./detector.js"

const BILLING = "/v1/sub2api/billing"
const USAGE = "/v1/usage"

export async function readProviders(directory) {
  const data = JSON.parse(await readFile(path.join(directory, "providers.json"), "utf8"))
  if (!Array.isArray(data.providers)) throw new Error("Invalid Magpie provider list")
  return data.providers
}

export function keysOf(provider) {
  return [{ key: provider.key }, ...(provider.keys || [])]
    .filter(k => typeof k?.key === "string" && k.key && k.key === k.key.trim())
    .map((k, i) => ({
      key: k.key, off: k.off, offUntil: k.offUntil, slot: i + 1,
      ref: createHash("sha256").update(k.key).digest("hex").slice(0, 10),
    }))
}

export function activeKeys(provider) {
  const seen = new Set()
  return keysOf(provider).filter(k => {
    if (isOff(k) || seen.has(k.key)) return false
    seen.add(k.key)
    return true
  })
}

export function isOff(item, now = Date.now()) {
  const until = item?.offUntil
  return Boolean(item?.off && (!until || Date.parse(until) > now))
}

function apiOrigins(provider) {
  return [...new Set([provider.chat, provider.responses, provider.anthropic, provider.gemini, provider.mediaURL].flatMap(raw => {
    try {
      const url = new URL(raw.trim())
      return url.protocol === "https:" && !url.username && !url.password ? [url.origin] : []
    } catch {
      return []
    }
  }))]
}

export function relayOrigin(provider) {
  try {
    const b = new URL(provider.balanceURL)
    if (b.protocol !== "https:" || b.username || b.password || b.search || b.hash ||
        !b.pathname.endsWith(USAGE) || (provider.balanceMethod || "GET").toUpperCase() !== "GET") return null
    return apiOrigins(provider).includes(b.origin) ? b.origin : null
  } catch {
    return null
  }
}

export function billingOrigins(providers) {
  return new Set(providers.filter(p => p && !p.hidden).map(relayOrigin).filter(Boolean))
}

export function rateQueryTarget(p, known = new Set()) {
  if (!p || isOff(p) || p.hidden) return { reason: "off" }
  const origins = apiOrigins(p)
  if (p.account || !keysOf(p).some(k => !isOff(k))) return { reason: "no-key" }
  if (p.balanceToken || p.authHeader || p.accessKeyID || p.clientCert ||
      Object.keys(p.headers || {}).length || Object.keys(p.keyBalanceAuth || {}).length) return { reason: "auth" }
  const own = relayOrigin(p)
  // Reuse a same-origin Sub2API signal from another provider. Don't guess
  // from names, sibling subdomains or a provider spanning multiple origins.
  const origin = own || (origins.length === 1 && known.has(origins[0]) ? origins[0] : null)
  return origin ? { origin } : { reason: "unknown" }
}

export function readRelayRate(data) {
  if (data?.object !== "sub2api.key_billing" || data.schema_version !== 1 || data.billing_scope !== "token") {
    throw new Error("Not a supported Sub2API Key billing response")
  }
  const multiplier = value => Number.isFinite(value) && value >= 0
  const models = []
  // Some relays extend the Key's response. Only display explicit model
  // multipliers; the upstream schema does not promise this optional map.
  const reported = data.model_rate_multipliers
  if (reported && typeof reported === "object" && !Array.isArray(reported)) {
    for (const [model, rate] of Object.entries(reported)) {
      if (model.trim() && model === model.trim() && multiplier(rate)) models.push({ model, rate })
    }
  }
  const rate = data.resolved_rate_multiplier ?? data.group_rate_multiplier
  const groupRate = multiplier(rate) ? rate : null
  if (groupRate === null && !models.length) {
    throw new Error("Billing response has no usable multipliers")
  }
  const distinct = new Set(models.map(({ rate }) => rate))
  const variesByModel = distinct.size > 1
  const variesWithTime = data.peak_rate_enabled === true
  // Relay extension: every model available to this Key has a fixed
  // effective rate in the map. Standard Sub2API makes no such claim.
  const fixed = data.model_rate_scope === "all_key_models_fixed" &&
    data.peak_rate_enabled === false && distinct.size === 1 &&
    models.length === Object.keys(reported).length &&
    (data.effective_rate_multiplier == null || data.effective_rate_multiplier === groupRate)
  const status = variesByModel && variesWithTime ? "model-and-time"
    : variesByModel ? "by-model"
    : variesWithTime ? "by-time"
    : fixed ? "uniform"
    : models.length ? "partial-models" : "group-only"
  return { groupRate, models, status, variesByModel, variesWithTime,
    ...(fixed ? { uniformRate: models[0].rate } : {}) }
}

export async function queryRelayRates({ directory, ids, fetchFn = fetch, signal }) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !/^[a-z0-9][a-z0-9_.-]*$/i.test(id))) {
    throw new Error("Name at least one provider by its exact ID")
  }
  const providers = await readProviders(directory)
  const known = billingOrigins(providers)
  const selected = [...new Set(ids)].map(id => {
    const matches = providers.filter(p => p?.id === id)
    const p = matches[0]
    const { origin, reason } = rateQueryTarget(p, known)
    if (matches.length !== 1 || !origin) {
      throw new Error(`Provider ${id} does not support online rate lookup${reason ? ` (${reason})` : ""}`)
    }
    return { p, origin, keys: activeKeys(p) }
  })

  const results = []
  for (const { p, origin, keys } of selected) for (const k of keys) {
    signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(8000)
    const request = { method: "GET", redirect: "error", headers: { Authorization: `Bearer ${k.key}`, Accept: "application/json" },
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout }
    const identity = { id: p.id, slot: k.slot }
    try {
      const response = await fetchFn(`${origin}${BILLING}`, request)
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`HTTP ${response.status}`)
      }
      let data
      try { data = JSON.parse(await readLimitedText(response)) } catch { throw new Error("Invalid billing response") }
      results.push({ ...identity, ...readRelayRate(data) })
    } catch (err) {
      signal?.throwIfAborted()
      // Never include a URL, response body, or a transport exception here.
      const reason = timeout.aborted ? "Billing query timed out"
        : err?.message?.match(/^(HTTP \d+|Invalid billing response|Not a supported Sub2API Key billing response|Billing response has no usable multipliers)$/)?.[0] || "Billing query failed"
      results.push({ ...identity, status: "failed", error: reason })
    }
  }
  return { applied: false, reason: "read-only", results }
}

export async function syncRelayRates(options) {
  // Backward-compatible CLI/tool call; model prices belong in the overview.
  const reading = await queryRelayRates(options)
  return { ...reading, results: reading.results.map(({ models, ...row }) => row) }
}
