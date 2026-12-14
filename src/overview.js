import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"

const nonnegative = value => Number.isFinite(value) && value >= 0 ? value : null
const positive = value => value > 0 ? nonnegative(value) : null
const originOf = value => {
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

export async function readOverview(file) {
  const { providers } = JSON.parse(await readFile(file, "utf8"))
  if (!Array.isArray(providers)) throw new Error("Magpie 配置缺少 providers 列表")
  let cache = {}
  try {
    cache = JSON.parse(await readFile(path.join(path.dirname(file), "key-rates.json"), "utf8")) ?? {}
  } catch (err) {
    if (err.code !== "ENOENT" && !(err instanceof SyntaxError)) throw err
  }

  return {
    at: new Date().toISOString(),
    providers: providers.filter(p => p?.id && p.key && !p.account).map(p => {
      const origins = [p.balanceURL, p.chat, p.responses, p.anthropic, p.gemini].map(originOf).filter(Boolean)
      const keys = [{ key: p.key, name: p.keyName }, ...(Array.isArray(p.keys) ? p.keys : [])]
        .filter(k => typeof k?.key === "string" && k.key)
        .map((k, i) => {
          const ref = createHash("sha256").update(k.key).digest("hex").slice(0, 10)
          const record = cache[`${p.id} ${ref}`]
          return {
            label: typeof k.name === "string" && k.name || "",
            number: i + 1,
            off: k.off === true,
            groupRate: record?.known === true && origins.includes(originOf(record.origin))
              ? nonnegative(record.rate) : null,
            priceRate: positive(p.keyPriceRates?.[ref]),
            factor: positive(p.keyRateFactors?.[ref]),
          }
        })
      return {
        id: p.id,
        name: p.name || p.id,
        off: p.off === true,
        topUpRate: positive(p.topUpRate),
        priceRate: positive(p.priceRate),
        endpointRates: Object.fromEntries(["chat", "responses", "anthropic", "gemini"]
          .filter(api => positive(p.endpointPriceRates?.[api]) !== null)
          .map(api => [api, p.endpointPriceRates[api]])),
        keys,
        models: (Array.isArray(p.models) ? p.models : []).filter(m => typeof m === "string" && m),
        noModels: p.noModels === true,
      }
    }),
  }
}
