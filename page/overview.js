async function openOverview() {
  const { lang, dark } = await magpie.ready
  const { port } = await magpie.options.get()
  const n = Number(port)
  const local = Number.isInteger(n) && n > 0 && n < 65536 ? n : 3497
  const target = new URL(magpie.service || `http://127.0.0.1:${local}/`)
  target.search = new URLSearchParams({ lang: lang || "en", theme: dark ? "dark" : "light" })
  // Magpie's bridge supplies the actual roster (IDs and names only).
  try {
    const providers = await magpie.read("providers:list")
    if (Array.isArray(providers)) target.searchParams.set("roster", JSON.stringify(providers))
  } catch { /* Older hosts can still show locally configured providers. */ }
  location.replace(target.href)
}

openOverview().catch(() => {
  document.querySelector("#status").textContent = "无法打开供应商速览 / Could not open provider overview."
})
