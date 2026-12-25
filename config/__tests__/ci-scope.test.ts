import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  BROWSER_AREAS,
  SMOKE_SPECS,
  scopeOf
} from "../../tools/ci/lib/ci-scope.mjs"

const root = resolve(import.meta.dirname, "../..")
const EVERYTHING = {
  docs_only: false,
  docs: true,
  unit: "all",
  extension: true,
  browser: "all",
  edge: true,
  persistence: true,
  olc: true
}

describe("CI scope", () => {
  it.each([
    ["a manifest", ["package.json"]],
    ["the lockfile", ["pnpm-lock.yaml"]],
    ["the workflow", [".github/workflows/ci.yml"]],
    ["a shared action", [".github/actions/setup/action.yml"]],
    ["the scope rules", ["tools/ci/lib/ci-scope.mjs"]],
    ["the build", ["wxt.config.ts"]],
    ["the docs packages", ["docs/package.json"]],
    [
      "a file the build bundles",
      ["tools/assets/onnxruntime-ThirdPartyNotices.txt.gz"]
    ],
    ["a folder no rule names", ["brand-new/file.ts"]],
    ["an unknown file beside a known one", ["README.md", "vercel.json"]],
    ["an empty list", []]
  ])("runs everything for %s", (_name, files) => {
    expect(scopeOf(files)).toEqual(EVERYTHING)
  })

  it("runs everything when asked to, whatever changed", () => {
    expect(scopeOf(["docs/proxy.ts"], { full: true })).toEqual(EVERYTHING)
  })

  it("runs only the docs job for website files and the docs tests", () => {
    expect(
      scopeOf([
        "docs/src/content/docs/guides/quick-start.md",
        "docs/proxy.ts",
        "src/lib/__tests__/agent-docs.test.ts"
      ])
    ).toEqual({
      docs_only: true,
      docs: true,
      unit: "none",
      extension: false,
      browser: "none",
      edge: false,
      persistence: false,
      olc: false
    })
  })

  it("packages olc when its installers change", () => {
    for (const path of ["docs/public/olc.sh", "docs/public/olc.ps1"])
      expect(scopeOf([path])).toMatchObject({ docs_only: false, olc: true })
  })

  it("does not build the extension for olc or for unit tests alone", () => {
    expect(scopeOf(["packages/olc/src/cli.ts"])).toMatchObject({
      olc: true,
      extension: false,
      browser: "none",
      unit: "affected"
    })
    expect(scopeOf(["src/lib/sqlite/__tests__/sync.test.ts"])).toMatchObject({
      extension: false,
      persistence: false,
      unit: "affected"
    })
  })

  it("runs an area's own browser specs and the smoke test", () => {
    expect(scopeOf(["src/lib/chat-import/chatgpt.ts"]).browser).toBe(
      "chat-backup,chat-import,install-and-boot"
    )
    expect(
      scopeOf(["e2e/chromium/critical/__tests__/chat-scroll.spec.ts"]).browser
    ).toBe("chat-scroll,install-and-boot")
  })

  it("runs every browser spec once shared app code changes", () => {
    for (const path of [
      "src/features/chat/components/chat-input.tsx",
      "src/locales/en/translation.json",
      "packages/contracts/src/turns.ts",
      "e2e/chromium/fixtures/extension.ts"
    ])
      expect(
        scopeOf([path, "src/lib/chat-import/chatgpt.ts"]).browser,
        path
      ).toBe("all")
  })

  it("runs every unit test when their shared setup changes", () => {
    expect(scopeOf(["src/test/setup.ts"]).unit).toBe("all")
  })

  it("sends persistence paths to the migration gates", () => {
    for (const path of [
      "src/lib/persistence/chat-db-worker.ts",
      "src/lib/sqlite/migrations/001.ts",
      "src/lib/constants/keys.ts",
      "src/lib/constants.ts",
      "src/lib/storage/storage-key-registry.ts",
      "packages/contracts/src/turns.ts",
      "tools/verify/verify-opfs-migration.ts",
      "e2e/chromium/critical/__tests__/persistence.spec.ts",
      "wxt.config.ts",
      "pnpm-lock.yaml"
    ])
      expect(scopeOf([path]).persistence, path).toBe(true)
    for (const path of [
      "docs/readme.md",
      "src/features/chat/components/chat-input.tsx",
      "packages/olc/src/index.ts"
    ])
      expect(scopeOf([path]).persistence, path).toBe(false)
  })
})

describe("browser areas", () => {
  const tracked = execFileSync("git", ["ls-files", "src", "public"], {
    cwd: root,
    encoding: "utf8"
  }).split("\n")

  /** A renamed folder would otherwise leave a rule that matches nothing. */
  it("names only folders and specs that exist", () => {
    for (const [pattern, specs] of BROWSER_AREAS) {
      expect(
        tracked.some((file) => pattern.test(file)),
        String(pattern)
      ).toBe(true)
      for (const spec of [...specs, ...SMOKE_SPECS])
        expect(
          existsSync(
            resolve(root, `e2e/chromium/critical/__tests__/${spec}.spec.ts`)
          ),
          spec
        ).toBe(true)
    }
  })
})
