import { test, expect, describe } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")

describe("Magpie 插件清单契约", () => {
  test("只添加独立速览页，不替换内置页面或启动服务", async () => {
    const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"))
    const entry = await fs.readFile(path.join(root, "index.js"), "utf8")
    const sourceFiles = await Promise.all([
      "src/detector.js",
      "src/configurator.js",
      "cli.js",
    ].map(file => fs.readFile(path.join(root, file), "utf8")))
    const source = [...sourceFiles, entry].join("\n")

    expect(pkg.name).toBe("magpie-provider-balance-probe")
    expect(pkg.version).toBe("0.0.2")
    expect(pkg.keywords).toContain("magpie-plugin")
    expect(pkg.magpie.page.file).toBe("page/index.html")
    expect(pkg.magpie.page.service).toBeUndefined()
    expect(pkg.magpie.page.replaces).toBeUndefined()
    expect(pkg.magpie.permissions).toBeUndefined()
    expect(pkg.files).toContain("page")
    expect(pkg.files).toContain("LICENSE")
    expect(pkg.files).toContain("CHANGELOG.md")
    expect(pkg.files).toContain("SECURITY.md")
    expect(entry).not.toContain("display")
    expect(source).not.toContain("balanceSummary")
    expect(source).not.toContain("sampleBalance")
    await fs.access(path.join(root, pkg.magpie.page.file))
  })
})
