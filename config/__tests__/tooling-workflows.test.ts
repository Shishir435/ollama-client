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
   * The planner decides how many shards there are. A planned shard no runner
   * picks up is a group of tests that silently never run.
   */
  it("runs exactly the shards the planner wrote", () => {
    expect(ci).toContain(
      "browser_shards: ${{ steps.checks.outputs.browser_shards }}"
    )
    expect(ci).toContain(
      "shard: ${{ fromJSON(needs.static-checks.outputs.browser_shards) }}"
    )
    const files = ci.match(/critical-shard-[^\s")]*/g) ?? []
    expect(files.length).toBeGreaterThan(0)
    expect(new Set(files)).toEqual(new Set(["critical-shard-${{"]))
    expect(
      readFileSync(
        resolve(root, "tools/verify/create-critical-browser-shards.mjs"),
        "utf8"
      )
    ).toContain("`critical-shard-${bin.shard}.grep`")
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
})

describe("scoped CI", () => {
  const ci = workflow("ci.yml")
  const job = (name: string) =>
    ci.slice(ci.indexOf(`  ${name}:\n`)).split(/\n  [a-z0-9-]+:\n/)[0] ?? ""

  it("runs everything on pushes and on pull requests into preview and main", () => {
    expect(job("changes")).toContain(
      '[ "$EVENT" != "pull_request" ] || [[ "$BASE_REF" =~ ^(preview|main)$ ]]'
    )
  })

  it("runs the docs tests in the docs job", () => {
    for (const path of [
      "src/lib/__tests__/agent-docs.test.ts",
      "src/lib/__tests__/agent-routing.test.ts",
      "src/lib/__tests__/generate-llms-docs.test.ts"
    ])
      expect(job("docs")).toContain(path)
  })

  it.each([
    ["static-checks", "docs_only == 'false'"],
    ["test-shards", "docs_only == 'false'"],
    ["docs", "docs == 'true'"],
    ["build", "extension == 'true'"],
    ["build-firefox", "extension == 'true'"],
    ["build-benchmark", "extension == 'true'"],
    ["olc-package", "olc == 'true'"]
  ])("runs %s only when the changed areas need it", (name, condition) => {
    expect(job(name)).toContain("needs: changes")
    expect(job(name)).toContain(`if: needs.changes.outputs.${condition}`)
  })

  it("keeps one verdict, and accepts only the skips it asked for", () => {
    const checks = job("checks")
    expect(checks).toContain("name: Typecheck, lint, test")
    expect(checks).toContain(
      "needs: [changes, static-checks, test-shards, docs]"
    )
    expect(checks).toContain('test "$DOCS" = success')
    expect(checks).toContain('test "$DOCS" = skipped')
    expect(checks).toContain('test "$TESTS" = skipped')
    expect(checks).toContain('test "$TESTS" = success')
  })
})
