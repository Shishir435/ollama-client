import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "../..")
const workflow = (name: string) =>
  readFileSync(resolve(root, ".github/workflows", name), "utf8")
const { scripts } = JSON.parse(
  readFileSync(resolve(root, "package.json"), "utf8")
) as { scripts: Record<string, string> }

const buildTargets = [
  "build",
  "build:firefox",
  "benchmark:build",
  "benchmark:build:firefox"
]
const gateCommands = [
  ...buildTargets,
  "check:browser-smoke",
  "e2e:chromium:critical",
  "e2e:firefox:ui",
  "verify:sw-turn-recovery",
  "verify:extraction-inert",
  "verify:opfs-migration",
  "verify:firefox-opfs-migration"
]

/** Expand orchestration aliases while leaving actual build/gate commands as leaves. */
const executionOrder = (command: string, parents: string[] = []): string[] => {
  if (gateCommands.includes(command)) return [command]
  if (parents.includes(command)) throw new Error(`Recursive script: ${command}`)
  return scripts[command].split(" && ").flatMap((step) => {
    const match = /^pnpm ([\w:-]+)$/.exec(step)
    return match && scripts[match[1]]
      ? executionOrder(match[1], [...parents, command])
      : [step]
  })
}

describe("tooling workflow execution", () => {
  it.each(["verify:browser-smoke", "verify:local-browsers"])(
    "%s builds each production target only once before checking it",
    (command) => {
      const order = executionOrder(command)
      expect(order.filter((step) => buildTargets.includes(step))).toEqual([
        "build",
        "build:firefox"
      ])
      expect(order.indexOf("check:browser-smoke")).toBeGreaterThan(
        order.indexOf("build:firefox")
      )
    }
  )

  it.each(["verify:release", "e2e:release"])(
    "%s builds each release target once and retains all recovery gates",
    (command) => {
      const order = executionOrder(command)
      expect(order.filter((step) => buildTargets.includes(step))).toEqual(
        buildTargets
      )
      for (const gate of gateCommands.slice(5)) {
        expect(order.filter((step) => step === gate)).toHaveLength(1)
        expect(order.indexOf(gate)).toBeGreaterThan(
          order.indexOf("benchmark:build:firefox")
        )
      }
    }
  )

  it("can run release browser gates on CI artifacts without rebuilding", () => {
    const order = executionOrder("e2e:release:run")
    expect(order.filter((step) => buildTargets.includes(step))).toEqual([])
    expect(order).toEqual(gateCommands.slice(5))
  })

  it("keeps ordinary verification free of browser and documentation builds", () => {
    const order = executionOrder("verify")
    expect(order.some((step) => buildTargets.includes(step))).toBe(false)
    expect(order.some((step) => step.includes("docs build"))).toBe(false)
    expect(order).toContain("vitest run")
  })
})

describe("release gate resolution", () => {
  const ci = workflow("ci.yml")
  const release = workflow("release.yml")

  it("names a CI job that release.yml can resolve", () => {
    const gate = /select\(\.name == "([^"]+)"\)/.exec(release)?.[1]
    expect(gate).toBeDefined()
    expect(ci).toContain(`    name: ${gate}\n`)
  })

  it("aggregates every browser job behind that name", () => {
    expect(ci).toContain("    name: Critical browser gates\n    needs: [e2e]\n")
  })
})

describe("browser gate sharding", () => {
  const ci = workflow("ci.yml")

  /**
   * The shard count is written in four places the workflow cannot derive from
   * one another: the planner argument, the job name, the matrix and the grep
   * file each shard reads. A planned shard no runner picks up is a group of
   * tests that silently never run.
   */
  it("writes one shard count everywhere it appears", () => {
    const planned = /create-critical-browser-shards\.mjs (\d+)/.exec(ci)?.[1]
    const named =
      /Critical browser gates \(shard \$\{\{ matrix\.shard \}\}\/(\d+)\)/.exec(
        ci
      )?.[1]
    const matrix =
      /name: Critical browser gates \(shard[\s\S]*?shard: \[([\d, ]+)\]/.exec(
        ci
      )?.[1]
    const files = [
      ...ci.matchAll(/critical-shard-\$\{\{ matrix\.shard \}\}-of-(\d+)\.grep/g)
    ]
    expect(planned).toBeDefined()
    expect(named).toBe(planned)
    expect(matrix?.split(",").map((value) => Number(value.trim()))).toEqual(
      Array.from({ length: Number(planned) }, (_, index) => index + 1)
    )
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) expect(file[1]).toBe(planned)
  })

  it("keeps the migration gates behind the changed-area check on pull requests", () => {
    for (const job of [
      "persistence-migration",
      "persistence-migration-firefox"
    ]) {
      const block = ci
        .slice(ci.indexOf(`  ${job}:\n`))
        .split(/\n  [a-z-]+:\n/)[0]
      expect(block).toContain("needs.changes.outputs.persistence == 'true'")
    }
  })

  /**
   * The classifier is the only thing standing between a persistence change and
   * a skipped migration gate, so the pattern the workflow runs is the one
   * tested, not a copy of it.
   */
  it("classifies persistence paths as needing the migration gates", () => {
    const source = /PATTERN='([^']+)'/.exec(ci)?.[1]
    expect(source).toBeDefined()
    const pattern = new RegExp(source ?? "")
    for (const path of [
      "src/lib/persistence/chat-db-worker.ts",
      "src/lib/sqlite/migrations/001.ts",
      "src/lib/constants/keys.ts",
      "src/lib/constants.ts",
      "src/lib/storage/storage-key-registry.ts",
      "packages/contracts/src/turns.ts",
      "tools/verify/verify-opfs-migration.ts",
      "wxt.config.ts",
      "pnpm-lock.yaml"
    ]) {
      expect(pattern.test(path), path).toBe(true)
    }
    for (const path of [
      "docs/readme.md",
      "src/features/chat/components/chat-input.tsx",
      "packages/olc/src/index.ts"
    ]) {
      expect(pattern.test(path), path).toBe(false)
    }
  })

  it("keeps migration checks for app changes targeting release, preview and main", () => {
    expect(ci).toContain("grep -Eq '^(release/.+|preview|main)$'")
  })

  /**
   * Work shard 1 does beside its tests is weight it has already carried.
   * Without the reserve it finished last on 58% of runs.
   */
  it("reserves the shard-1 extras only for shards that exist", () => {
    const timings = JSON.parse(
      readFileSync(
        resolve(root, "tools/benchmarks/critical-browser-test-timings.json"),
        "utf8"
      )
    ) as { reservedMs?: Record<string, number> }
    const shards = Number(
      /create-critical-browser-shards\.mjs (\d+)/.exec(ci)?.[1]
    )
    const reserved = Object.entries(timings.reservedMs ?? {})
    expect(reserved.length).toBeGreaterThan(0)
    expect(timings.reservedMs?.["1"]).toBeGreaterThan(0)
    for (const [shard, ms] of reserved) {
      expect(Number(shard)).toBeGreaterThanOrEqual(1)
      expect(Number(shard)).toBeLessThanOrEqual(shards)
      expect(ms).toBeGreaterThan(0)
    }
  })

  it("runs the migration gates when the file list may be truncated", () => {
    expect(ci).toContain("persistence=true")
    expect(ci).toContain("length > 0 and length < 3000")
    expect(ci).toContain("previous_filename")
  })
})

describe("docs-only CI", () => {
  const ci = workflow("ci.yml")
  const job = (name: string) =>
    ci.slice(ci.indexOf(`  ${name}:\n`)).split(/\n  [a-z0-9-]+:\n/)[0] ?? ""

  it("scopes the docs job to website files and the docs tests it runs", () => {
    const classifier = job("changes")
    const docsPattern = new RegExp(
      /DOCS_PATTERN='([^']+)'/.exec(classifier)![1]
    )
    const sharedPattern = new RegExp(
      /SHARED_DOCS_PATTERN='([^']+)'/.exec(classifier)![1]
    )
    const isDocsPath = (path: string) =>
      docsPattern.test(path) && !sharedPattern.test(path)
    expect(isDocsPath("docs/src/content/docs/guides/quick-start.md")).toBe(true)
    expect(isDocsPath("docs/proxy.ts")).toBe(true)
    for (const path of [
      "src/lib/__tests__/agent-docs.test.ts",
      "src/lib/__tests__/agent-routing.test.ts",
      "src/lib/__tests__/generate-llms-docs.test.ts"
    ]) {
      expect(isDocsPath(path), path).toBe(true)
      expect(job("docs")).toContain(path)
    }
    for (const path of [
      "docs/public/olc.sh",
      "docs/public/olc.ps1",
      "docs/package.json",
      "src/lib/provider.ts",
      "pnpm-lock.yaml",
      "vercel.json",
      ".github/workflows/ci.yml"
    ]) {
      expect(isDocsPath(path), path).toBe(false)
    }
  })

  it("skips the app job roots and keeps a verdict for both scopes", () => {
    for (const name of [
      "static-checks",
      "test-shards",
      "build",
      "build-firefox",
      "build-benchmark",
      "olc-package"
    ]) {
      expect(job(name), name).toContain("needs: changes")
      expect(job(name), name).toContain(
        "if: needs.changes.outputs.docs_only == 'false'"
      )
    }
    const checks = job("checks")
    expect(checks).toContain("name: Typecheck, lint, test")
    expect(checks).toContain(
      "needs: [changes, static-checks, test-shards, docs]"
    )
    expect(checks).toContain('test "$DOCS" = success')
    expect(checks).toContain('test "$TESTS" = skipped')
    expect(checks).toContain('test "$TESTS" = success')
  })
})
