import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  manifestSignature,
  normalizeToolDefinitions,
  ToolManifest
} from "../tool-manifest.js"

const created: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "olc-test-"))
  created.push(dir)
  return dir
}

afterEach(() => {
  while (created.length > 0) {
    rmSync(created.pop() as string, { recursive: true, force: true })
  }
})

const tool = (name: string, description = "") => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties: {} }
  }
})

describe("normalizeToolDefinitions", () => {
  it("keeps named function tools and drops the rest", () => {
    expect(
      normalizeToolDefinitions([
        tool("list_tabs"),
        { type: "function" },
        { type: "function", function: { name: "  " } },
        "nonsense"
      ]).map((definition: { name: string }) => definition.name)
    ).toEqual(["list_tabs"])
  })

  it("is order-independent so a reordered request is not a change", () => {
    const first = normalizeToolDefinitions([tool("b"), tool("a")])
    const second = normalizeToolDefinitions([tool("a"), tool("b")])
    expect(manifestSignature(first)).toBe(manifestSignature(second))
  })

  it("drops duplicates by name", () => {
    expect(normalizeToolDefinitions([tool("a"), tool("a")])).toHaveLength(1)
  })
})

const PLUGIN_SOURCE = fileURLToPath(new URL("../plugin", import.meta.url))

/** A manifest whose plugin has been materialized, as a serving proxy's is. */
const installedManifest = (endpoint = "http://127.0.0.1:8083/bridge/call") => {
  const manifest = new ToolManifest({
    directory: join(tempDir(), "plugin"),
    endpoint,
    token: "t"
  })
  manifest.install({
    sourceDirectory: PLUGIN_SOURCE,
    pluginRuntimeDirectory: null
  })
  return manifest
}

describe("ToolManifest", () => {
  it("reports a change only when registration would differ", () => {
    const manifest = installedManifest()

    expect(manifest.sync([tool("list_tabs")])).toEqual({
      changed: true,
      names: ["list_tabs"],
      installed: true
    })
    expect(manifest.sync([tool("list_tabs")]).changed).toBe(false)
    expect(manifest.sync([tool("list_tabs", "now described")]).changed).toBe(
      true
    )
    expect(
      manifest.sync([tool("list_tabs", "now described"), tool("read_tab")])
    ).toEqual({
      changed: true,
      names: ["list_tabs", "read_tab"],
      installed: true
    })
    expect(manifest.sync([]).names).toEqual([])
  })

  /**
   * A proxy that adopts a running OpenCode never used to reach `install`, so
   * its manifest file was never written — and `sync` still named the tools as
   * if they had been published. Offering the model a tool that exists nowhere
   * is what produced replies narrating a bridge error instead of an answer.
   */
  it("reports no usable tools until the plugin is installed", () => {
    const directory = join(tempDir(), "plugin")
    const warnings: string[] = []
    const manifest = new ToolManifest({
      directory,
      endpoint: "http://127.0.0.1:8085/bridge/call",
      token: "t",
      log: (message) => warnings.push(message)
    })

    const first = manifest.sync([tool("list_tabs"), tool("read_tab")])
    expect(first.installed).toBe(false)
    expect(first.names).toEqual([])
    expect(existsSync(join(directory, "manifest.json"))).toBe(false)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("not installed")

    // Said once, not once per request.
    manifest.sync([tool("list_tabs")])
    expect(warnings).toHaveLength(1)

    manifest.install({
      sourceDirectory: PLUGIN_SOURCE,
      pluginRuntimeDirectory: null
    })
    const published = manifest.sync([tool("list_tabs"), tool("read_tab")])
    expect(published).toEqual({
      changed: true,
      names: ["list_tabs", "read_tab"],
      installed: true
    })
    expect(
      JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")).tools
    ).toHaveLength(2)
  })

  it("writes the plugin, its manifest, and the runtime link", () => {
    const directory = join(tempDir(), "plugin")
    const runtime = tempDir()
    const manifest = new ToolManifest({
      directory,
      endpoint: "http://127.0.0.1:8083/bridge/call",
      token: "secret"
    })

    const result = manifest.install({
      sourceDirectory: fileURLToPath(new URL("../plugin", import.meta.url)),
      pluginRuntimeDirectory: runtime
    })

    expect(result.linked).toBe(true)
    expect(existsSync(join(directory, "bridge.ts"))).toBe(true)
    expect(existsSync(join(directory, "json-schema.ts"))).toBe(true)
    expect(lstatSync(join(directory, "node_modules")).isSymbolicLink()).toBe(
      true
    )
    expect(manifest.pluginEntry).toBe(`file://${join(directory, "bridge.ts")}`)

    manifest.sync([tool("list_tabs")])
    const written = JSON.parse(
      readFileSync(join(directory, "manifest.json"), "utf8")
    )
    expect(written).toMatchObject({
      endpoint: "http://127.0.0.1:8083/bridge/call",
      token: "secret",
      tools: [{ name: "list_tabs" }]
    })
  })

  describe("in a directory the user named", () => {
    const install = (directory: string, ownsDirectory = false) => {
      const manifest = new ToolManifest({
        directory,
        ownsDirectory,
        endpoint: "e",
        token: "t"
      })
      return {
        manifest,
        run: () =>
          manifest.install({
            sourceDirectory: PLUGIN_SOURCE,
            pluginRuntimeDirectory: tempDir()
          })
      }
    }

    it("removes only what it wrote", () => {
      const directory = tempDir()
      mkdirSync(join(directory, "src"))
      writeFileSync(join(directory, "src", "main.ts"), "mine")
      writeFileSync(join(directory, "notes.txt"), "mine")
      const { manifest, run } = install(directory)

      expect(run().linked).toBe(true)
      manifest.remove()

      expect(readdirSync(directory).sort()).toEqual(["notes.txt", "src"])
      expect(readFileSync(join(directory, "src", "main.ts"), "utf8")).toBe(
        "mine"
      )
    })

    it("keeps an empty directory that was already there", () => {
      const directory = tempDir()
      const { manifest, run } = install(directory)
      run()
      manifest.remove()
      expect(readdirSync(directory)).toEqual([])
    })

    it("removes the directory it had to create", () => {
      const directory = join(tempDir(), "new")
      const { manifest, run } = install(directory)
      run()
      manifest.remove()
      expect(existsSync(directory)).toBe(false)
    })

    it.each(["manifest.json", "bridge.ts"])(
      "refuses to overwrite a %s it did not write",
      (file) => {
        const directory = tempDir()
        writeFileSync(join(directory, file), '{"name":"mine"}')
        const { manifest, run } = install(directory)

        expect(run).toThrow(file)
        manifest.remove()

        expect(readdirSync(directory)).toEqual([file])
        expect(readFileSync(join(directory, file), "utf8")).toBe(
          '{"name":"mine"}'
        )
      }
    )

    it("refuses a directory with installed packages in it", () => {
      const directory = tempDir()
      mkdirSync(join(directory, "node_modules", "left-pad"), {
        recursive: true
      })
      const { manifest, run } = install(directory)

      expect(run).toThrow("node_modules")
      manifest.remove()

      expect(existsSync(join(directory, "node_modules", "left-pad"))).toBe(true)
    })

    it("installs again over what a crashed run left behind", () => {
      const directory = tempDir()
      install(directory).run()
      expect(install(directory).run().linked).toBe(true)
    })

    it("still deletes olc's own temp directory whole", () => {
      const directory = join(tempDir(), "port-8084")
      const { manifest, run } = install(directory, true)
      run()
      writeFileSync(join(directory, "stale.txt"), "")
      manifest.remove()
      expect(existsSync(directory)).toBe(false)
    })
  })

  it("does not link a runtime directory that does not exist", () => {
    const directory = join(tempDir(), "plugin")
    const manifest = new ToolManifest({ directory, endpoint: "e", token: "t" })

    const result = manifest.install({
      sourceDirectory: fileURLToPath(new URL("../plugin", import.meta.url)),
      pluginRuntimeDirectory: join(tmpdir(), "olc-missing-runtime")
    })

    expect(result.linked).toBe(false)
  })

  it("names the tools OpenCode failed to register", () => {
    const manifest = new ToolManifest({
      directory: tempDir(),
      endpoint: "e",
      token: "t"
    })
    manifest.sync([tool("list_tabs"), tool("read_tab")])

    expect(manifest.missingRegistrations(["bash", "list_tabs"])).toEqual([
      "read_tab"
    ])
    expect(manifest.missingRegistrations([])).toEqual(["list_tabs", "read_tab"])
  })
})
