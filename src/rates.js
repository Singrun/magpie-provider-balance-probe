import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { readLimitedText } from "./detector.js"

const exec = promisify(execFile)
const BILLING = "/v1/sub2api/billing"
const USAGE = "/v1/usage"

export async function readProviders(directory) {
  const data = JSON.parse(await readFile(path.join(directory, "providers.json"), "utf8"))
  if (!Array.isArray(data.providers)) throw new Error("Invalid Magpie provider list")
  return data.providers
}

export function keysOf(provider) {
  return [{ key: provider.key, name: provider.keyName }, ...(provider.keys || [])]
    .filter(k => typeof k?.key === "string" && k.key && k.key === k.key.trim())
    .map((k, i) => ({
      ...k, label: k.name || `Key ${i + 1}`,
      ref: createHash("sha256").update(k.key).digest("hex").slice(0, 10),
    }))
}

export function relayOrigin(provider) {
  try {
    const b = new URL(provider.balanceURL)
    if (b.protocol !== "https:" || b.username || b.password || b.search || b.hash || b.pathname !== USAGE) return null
    const sameOrigin = [provider.chat, provider.responses, provider.anthropic].some(raw => {
      try { return new URL(raw).origin === b.origin } catch { return false }
    })
    return sameOrigin ? b.origin : null
  } catch {
    return null
  }
}

export function canSyncRates(p) {
  return Boolean(p && !p.account && !p.off && !p.hidden && !p.balanceToken &&
    !Object.keys(p.headers || {}).length && relayOrigin(p) && keysOf(p).some(k => !k.off))
}

export function readRelayRate(data) {
  if (data?.object !== "sub2api.key_billing" || data.schema_version !== 1 || data.billing_scope !== "token") {
    throw new Error("Not a supported Sub2API Key billing response")
  }
  const rate = data.resolved_rate_multiplier ?? data.group_rate_multiplier
  if (data.peak_rate_enabled !== false || (data.effective_rate_multiplier != null && data.effective_rate_multiplier !== rate)) {
    throw new Error("Time-dependent or adjusted rate cannot be saved as a fixed Key rate")
  }
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1000 || Math.abs(rate * 1000 - Math.round(rate * 1000)) > 1e-6) {
    throw new Error("Rate cannot be represented by Magpie’s fixed Key rate")
  }
  return rate
}

export async function syncRelayRates({ directory, ids, apply = false, fetchFn = fetch, signal }) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !/^[a-z0-9][a-z0-9_.-]*$/i.test(id))) {
    throw new Error("Name at least one provider by its exact ID")
  }
  const providers = await readProviders(directory)
  const selected = [...new Set(ids)].map(id => {
    const matches = providers.filter(p => p?.id === id)
    const p = matches[0]
    if (matches.length !== 1 || !canSyncRates(p)) {
      throw new Error(`Provider ${id} is not an enabled Sub2API relay with default Key authentication`)
    }
    const keys = keysOf(p).filter(k => !k.off)
    return { p, origin: relayOrigin(p), keys: [...new Map(keys.map(k => [k.ref, k])).values()] }
  })

  // Finish reading every selected key before saving any of them.
  const plan = []
  for (const { p, origin, keys } of selected) for (const k of keys) {
    signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(8000)
    const request = { method: "GET", redirect: "error", headers: { Authorization: `Bearer ${k.key}`, Accept: "application/json" },
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout }
    let rate
    try {
      const response = await fetchFn(`${origin}${BILLING}`, request)
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`HTTP ${response.status}`)
      }
      let data
      try { data = JSON.parse(await readLimitedText(response)) } catch { throw new Error("Invalid billing response") }
      rate = readRelayRate(data)
    } catch (err) {
      // Never include a URL, response body, or a transport exception here.
      const reason = err.message?.match(/^(HTTP \d+|Invalid billing response|Not a supported Sub2API Key billing response|Time-dependent or adjusted rate cannot be saved as a fixed Key rate|Rate cannot be represented by Magpie’s fixed Key rate)$/)?.[0] || "Billing query failed"
      throw new Error(`${p.id} / ${k.label}: ${reason}`)
    }
    plan.push({ id: p.id, key: k.label, ref: k.ref, rate })
  }

  if (apply) {
    signal?.throwIfAborted()
    const { stdout } = await exec("magpie", ["data"], { timeout: 6000 })
    const config = stdout.split(/\r?\n/).find(line => line.startsWith("files: "))?.slice(7)
    if (!config || path.resolve(config) !== path.resolve(directory)) throw new Error("Magpie CLI is using a different configuration directory")
    const current = await readProviders(directory)
    if (selected.some(({ p }) => JSON.stringify(current.find(v => v?.id === p.id)) !== JSON.stringify(p))) {
      throw new Error("Provider configuration changed during the query; retry")
    }
    const saved = []
    for (const { id, key, ref, rate } of plan) {
      try {
        if (!signal?.aborted) {
          await exec("magpie", ["provider", "key-rate", id, ref, String(rate)], { timeout: 10000 })
          saved.push(`${id}/${key}`)
          continue
        }
      } catch { /* report progress without printing CLI output */ }
      throw new Error(`Could not save ${id}/${key}; saved: ${saved.join(", ") || "none"}`)
    }
  }
  return { applied: apply, results: plan.map(({ id, key, rate }) => ({ id, key, rate })) }
}
