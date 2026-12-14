const $ = id => document.getElementById(id)
const labels = {
  en: {
    title: "Provider overview", refresh: "Reload snapshot", provider: "Provider",
    rates: "Rates", models: "Configured models", snapshot: "Snapshot",
    empty: "No provider snapshot. Generate one with the command in the plugin README, then reload.",
    error: "Could not load the snapshot.", noProviders: "The snapshot has no API key providers.",
    key: "Key", group: "Relay group rate", manual: "Manual Key rate", factor: "Key factor",
    topUp: "Top-up rate", price: "Provider price rate", unknown: "Not read", off: "Off",
    noModels: "No models selected for serving.", autoModels: "No explicit model list in this snapshot.",
  },
  zh: {
    title: "供应商速览", refresh: "重新读取快照", provider: "供应商",
    rates: "倍率", models: "已配置模型", snapshot: "快照时间",
    empty: "还没有供应商快照。用插件 README 中的命令生成后，重新读取。",
    error: "无法读取快照。", noProviders: "快照中没有 API Key 供应商。",
    key: "Key", group: "站点分组倍率", manual: "手设 Key 倍率", factor: "Key 结算系数",
    topUp: "充值折扣", price: "供应商价格倍率", unknown: "未读取", off: "已停用",
    noModels: "已设置为不提供模型。", autoModels: "快照中没有显式配置的模型列表。",
  },
}
let locale = "en", words = labels.en
let snapshot

function node(tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}

const rate = (value, missing = "—") => Number.isFinite(value) ? `${value}×` : missing

function drawProvider() {
  const p = snapshot.providers.find(p => p.id === $("provider").value)
  if (!p) return
  const fields = [
    [words.topUp, p.topUpRate],
    [words.price, p.priceRate],
    ...Object.entries(p.endpointRates || {}),
  ]
  $("rates").replaceChildren(...fields.flatMap(([label, value]) => [node("dt", label), node("dd", rate(value))]))
  $("columns").replaceChildren(...[words.key, words.group, words.manual, words.factor].map(text => node("th", text)))
  $("keys").replaceChildren(...p.keys.map(k => {
    const tr = document.createElement("tr")
    const name = k.label || `${words.key} ${k.number}`
    tr.append(...[
      k.off ? `${name} · ${words.off}` : name, rate(k.groupRate, words.unknown),
      rate(k.priceRate), rate(k.factor),
    ].map(text => node("td", text)))
    return tr
  }))
  $("models-title").textContent = `${words.models} · ${p.models.length}`
  $("model-note").textContent = p.models.length ? "" : p.noModels ? words.noModels : words.autoModels
  $("models").replaceChildren(...p.models.map(m => node("li", m)))
}

async function reload() {
  const button = $("refresh")
  if (button.disabled) return
  button.disabled = true
  $("status").textContent = ""
  $("empty").hidden = true
  try {
    const { overview } = await magpie.options.get()
    const selected = $("provider").value
    snapshot = overview
    if (!Array.isArray(snapshot?.providers) || !snapshot.providers.length) {
      $("content").hidden = true
      $("empty").textContent = snapshot ? words.noProviders : words.empty
      $("empty").hidden = false
      return
    }
    const at = new Date(snapshot.at)
    $("status").textContent = `${words.snapshot} · ${at.toLocaleString(locale)}`
    $("provider").replaceChildren(...snapshot.providers.map(p => {
      const option = node("option", p.off ? `${p.name} · ${words.off}` : p.name)
      option.value = p.id
      return option
    }))
    if (snapshot.providers.some(p => p.id === selected)) $("provider").value = selected
    drawProvider()
    $("content").hidden = false
  } catch {
    $("content").hidden = true
    $("empty").textContent = words.error
    $("empty").hidden = false
  } finally {
    button.disabled = false
  }
}

function localize(theme) {
  locale = theme.lang || "en"
  words = locale.startsWith("zh") ? labels.zh : labels.en
  for (const [id, label] of [["title", "title"], ["refresh", "refresh"], ["select-label", "provider"], ["rates-title", "rates"]]) {
    $(id).textContent = words[label]
  }
}

$("provider").addEventListener("change", drawProvider)
$("refresh").addEventListener("click", reload)
magpie.ready.then(theme => { localize(theme); return reload() })
