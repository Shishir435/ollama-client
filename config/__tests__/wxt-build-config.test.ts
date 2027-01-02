import { afterEach, describe, expect, it } from "vitest"
import {
  devEntrypointsToStrip,
  publicWasmAssets,
  stripDevEntrypoints
} from "../wxt-hooks"
import { persistenceDefines, vite } from "../wxt-vite"
import { zip } from "../wxt-zip"

/**
 * These two functions decide what a store package contains and which
 * persistence owner the background entry registers. A wrong answer still
 * builds; only a manual runner outside CI would notice.
 */

const CHROMIUM_STORE = { command: "build", browser: "chrome", benchmark: false }
const FIREFOX_STORE = { command: "build", browser: "firefox", benchmark: false }

describe("devEntrypointsToStrip", () => {
  it("keeps every dev-only page out of a store build", () => {
    expect(devEntrypointsToStrip(CHROMIUM_STORE)).toEqual([
      "benchmark",
      "persistence-verify",
      "ingestion-processor"
    ])
  })

  it("also drops the Chromium-only owner document on Firefox", () => {
    const stripped = devEntrypointsToStrip(FIREFOX_STORE)

    expect(stripped).toContain("persistence-host")
    expect(stripped).not.toContain("ingestion-processor")
  })

  it("keeps the dev pages in a benchmark build", () => {
    const stripped = devEntrypointsToStrip({
      ...CHROMIUM_STORE,
      benchmark: true
    })

    expect(stripped).toEqual(["ingestion-processor"])
  })

  it("keeps them in a dev server run without any env var", () => {
    const stripped = devEntrypointsToStrip({
      command: "serve",
      browser: "chrome",
      benchmark: false
    })

    expect(stripped).toEqual(["ingestion-processor"])
  })
})

describe("publicWasmAssets", () => {
  const destinations = (target: {
    command: string
    browser: string
    benchmark: boolean
  }) => publicWasmAssets(target).map((asset) => asset.relativeDest)

  it("ships only the official sqlite3.wasm in a store build", () => {
    for (const target of [CHROMIUM_STORE, FIREFOX_STORE]) {
      expect(destinations(target)).toEqual(["assets/sqlite3.wasm"])
    }
  })

  it("adds the sql.js binary to the builds that keep the measurement pages", () => {
    for (const target of [
      { ...CHROMIUM_STORE, benchmark: true },
      { command: "serve", browser: "chrome", benchmark: false },
      { command: "serve", browser: "firefox", benchmark: false }
    ]) {
      expect(destinations(target)).toEqual([
        "assets/sqlite3.wasm",
        "assets/sql-wasm.wasm"
      ])
    }
  })

  it("copies the sql.js binary from the devDependency, not a committed copy", () => {
    const [, sqlJs] = publicWasmAssets({ ...CHROMIUM_STORE, benchmark: true })

    expect(sqlJs.absoluteSrc).toMatch(
      /node_modules[\\/]sql\.js[\\/]dist[\\/]sql-wasm\.wasm$/
    )
  })
})

describe("persistenceDefines", () => {
  it("resolves the owner topology from the browser alone", () => {
    expect(persistenceDefines("firefox").__FIREFOX_BG_OWNER__).toBe("true")
    expect(persistenceDefines("chrome").__FIREFOX_BG_OWNER__).toBe("false")
  })
})

/**
 * The verify page and a live production owner have to arrive in one build, or
 * verify:opfs-migration measures an absent owner. That broke once in the
 * wiring rather than in either function above, so these run the real
 * factories against real environment variables.
 */
describe("env wiring", () => {
  const original = process.env.WXT_BENCHMARK

  afterEach(() => {
    if (original === undefined) delete process.env.WXT_BENCHMARK
    else process.env.WXT_BENCHMARK = original
  })

  const definesFor = (browser: string): Record<string, string> => {
    const config = vite({ browser } as Parameters<typeof vite>[0]) as {
      define: Record<string, string>
    }
    return config.define
  }

  const strippedFor = (browser: string): string[] => {
    const entrypoints = [
      { name: "benchmark" },
      { name: "persistence-verify" },
      { name: "persistence-host" },
      { name: "ingestion-processor" },
      { name: "background" }
    ]
    const before = entrypoints.map((entry) => entry.name)
    stripDevEntrypoints("build", browser, entrypoints)
    const after = new Set(entrypoints.map((entry) => entry.name))
    return before.filter((name) => !after.has(name))
  }

  it("ships persistence-verify beside the production owner in a benchmark build", () => {
    process.env.WXT_BENCHMARK = "1"

    expect(strippedFor("chrome")).not.toContain("persistence-verify")
    expect(definesFor("chrome").__FIREFOX_BG_OWNER__).toBe("false")
    expect(definesFor("firefox").__FIREFOX_BG_OWNER__).toBe("true")
  })

  it("strips every dev page with no env set", () => {
    delete process.env.WXT_BENCHMARK

    expect(strippedFor("chrome")).toEqual([
      "benchmark",
      "persistence-verify",
      "ingestion-processor"
    ])
  })
})

describe("module preloading", () => {
  it("emits no preload hints for either browser", () => {
    // Extension chunks are on local disk, so a preload hint starts nothing
    // early — and Chrome charges for each unused one twice, as "preloaded but
    // not used" and as a cross-world resource mismatch. That was 46 console
    // warnings on one page load, burying the extension's own logs.
    for (const browser of ["chrome", "firefox"]) {
      const config = vite({ browser } as Parameters<typeof vite>[0]) as {
        build?: { modulePreload?: unknown }
      }
      expect(config.build?.modulePreload).toBe(false)
    }
  })
})

describe("zip", () => {
  it("keeps local benchmark output out of the store sources archive", () => {
    expect(zip.excludeSources).toEqual(
      expect.arrayContaining([
        "artifacts/**",
        "build/**",
        "coverage/**",
        "agent-*.json"
      ])
    )
  })
})
