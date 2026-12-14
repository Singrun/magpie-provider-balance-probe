/**
 * magpie-provider-balance-probe: Magpie 第三方 Provider 余额探针工具插件
 * 提供按需维护工具及 Magpie 供应商速览。
 */

import { autoConfigureProviders } from "./src/configurator.js"

const ProviderBalanceProbePlugin = async (input, options) => {
  if (input?.magpie && input.directory) {
    const { startOverview } = await import("./src/overview.js")
    startOverview(input.directory, options?.port)
  }
  return {
    tool: {
      sync_provider_group_rates: {
        description: "读取指定 Sub2API 供应商的在线倍率；apply=true 时保存为 Magpie 原生 Key 专属价格倍率",
        args: {
          type: "object",
          properties: {
            providers: { type: "array", items: { type: "string" }, minItems: 1 },
            apply: { type: "boolean", default: false },
          },
          required: ["providers"],
        },
        async execute(args, ctx) {
          const { syncRelayRates } = await import("./src/rates.js")
          return JSON.stringify(await syncRelayRates({
            directory: input.directory, ids: args.providers, apply: args.apply === true, signal: ctx?.abort,
          }))
        },
      },
      auto_configure_provider_balances: {
        description: "按需探测 Sub2API、New-API / One-API、LiteLLM 专用余额接口，并修复 Magpie 原生余额配置",
        args: {
          type: "object",
          properties: {
            force: {
              type: "boolean",
              description: "是否重新探测默认 API Key 鉴权的供应商（可选；不会探测自定义认证供应商）",
            },
            providers: { type: "array", items: { type: "string" }, minItems: 1, description: "只处理这些供应商 ID；省略时扫描全部" },
            dryRun: { type: "boolean", default: false, description: "只验证接口，不保存配置" },
          },
        },
        async execute(args, ctx) {
          const res = await autoConfigureProviders({
            customDir: input?.magpie ? input.directory : undefined,
            ids: args?.providers,
            dryRun: args?.dryRun === true,
            force: Boolean(args?.force),
            signal: ctx?.abort,
          })
          return JSON.stringify(res, null, 2)
        },
      },
    },
  }
}

export default ProviderBalanceProbePlugin
