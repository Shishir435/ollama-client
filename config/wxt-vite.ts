import react from "@vitejs/plugin-react"
import { visualizer } from "rollup-plugin-visualizer"
import type { defineConfig } from "wxt"

type WxtViteFactory = NonNullable<Parameters<typeof defineConfig>[0]["vite"]>
type WxtViteConfig = ReturnType<WxtViteFactory>

/**
 * Build-time flag that decides which persistence owner the background entry
 * registers, and therefore which owner-shaped chunk it bundles at all.
 *
 * `__FIREFOX_BG_OWNER__` resolves the production topology at build time so the
 * unused branch — and its ~1.4 MB SQLite worker chunk — is dead-code
 * eliminated. Firefox MV2 hosts the worker in its persistent background page;
 * Chromium delegates to the offscreen document, so its background never
 * bundles the worker.
 *
 * Never tied to WXT_BENCHMARK: persistence-verify.html ships in that build to
 * drive the production owner, and proves nothing if that owner stands down.
 */
export const persistenceDefines = (
  browser: string
): Record<string, string> => ({
  __FIREFOX_BG_OWNER__: JSON.stringify(browser === "firefox")
})

/**
 * Drop the content-hashed sqlite3-<hash>.wasm that the sqlite-wasm emscripten
 * glue's `new URL("sqlite3.wasm", import.meta.url)` makes the bundler emit.
 *
 * It is byte-identical to the stable assets/sqlite3.wasm copied in
 * `build:publicAssets`, and the worker inits with wasmBinary from that stable
 * copy, so the glue never fetches the hashed URL. Removing it at generateBundle
 * means it is never written, never recorded in the manifest, and never packaged
 * — no ENOENT warning, single copy in both the unpacked build and the zip.
 */
const dropRedundantSqliteWasm = {
  name: "wxt:drop-redundant-sqlite-wasm",
  generateBundle(_options: unknown, bundle: Record<string, unknown>) {
    for (const fileName of Object.keys(bundle)) {
      if (/(^|\/)sqlite3-[^/]*\.wasm$/.test(fileName)) {
        delete bundle[fileName]
      }
    }
  }
}

/**
 * No `<link rel="modulepreload">` in extension pages.
 *
 * Preload hints exist to start a network fetch before the import graph asks
 * for it. Extension chunks are already on local disk, so the hint buys nothing
 * measurable — and Chrome charges for it twice in the console: once per chunk
 * that is not evaluated within a few seconds of load (the offscreen host
 * evaluates almost nothing itself; its work is in a Worker), and once per
 * "cross-world extension resource mismatch", because a preload issued in one
 * extension world does not satisfy a fetch from another. That was 46 warnings
 * on a single page load, drowning the extension's own logs.
 *
 * `false` disables the preload links and the polyfill together. Chunks still
 * load, on demand through the module graph, which is what was happening
 * anyway.
 */
export const vite: WxtViteFactory = (env) =>
  ({
    build: { modulePreload: false },
    define: persistenceDefines(env.browser),
    plugins: [
      dropRedundantSqliteWasm,
      react({
        exclude: [/node_modules/, /src\/i18n\/resources\.ts$/],
        babel: {
          plugins: [["babel-plugin-react-compiler"]]
        }
      }),
      ...(process.env.WXT_ANALYZE === "1"
        ? [visualizer({ open: false, filename: "stats.html" })]
        : [])
    ]
  }) as WxtViteConfig
