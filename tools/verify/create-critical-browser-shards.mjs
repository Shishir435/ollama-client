#!/usr/bin/env node

import { spawnSync } from "node:child_process"
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { planShards } from "./lib/critical-shard-plan.mjs"

const repositoryRoot = resolve(import.meta.dirname, "../..")
const [maxShardsArgument, specsArgument = "all"] = process.argv.slice(2)
const maxShards = Number(maxShardsArgument)

if (!Number.isInteger(maxShards) || maxShards < 1) {
  throw new Error(
    "Usage: create-critical-browser-shards.mjs <most shards> [all|spec,spec]"
  )
}

/** A shard spends about 45 seconds on setup, so shorter ones are mostly setup. */
const SHARD_TARGET_MS = 60_000

const timingPath = resolve(
  repositoryRoot,
  "tools/benchmarks/critical-browser-test-timings.json"
)
const timingData = JSON.parse(readFileSync(timingPath, "utf8"))
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm"
const listing = spawnSync(
  pnpmCommand,
  [
    "exec",
    "playwright",
    "test",
    "--grep",
    "@critical",
    "--list",
    "--reporter=list"
  ],
  {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0" }
  }
)

if (listing.error) throw listing.error
if (listing.status !== 0) {
  process.stderr.write(listing.stderr ?? "")
  process.stderr.write(listing.stdout ?? "")
  throw new Error(`Playwright test discovery exited with ${listing.status}`)
}

const listed = listing.stdout
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line.startsWith("["))
  .map((line) => {
    const parts = line.split(" › ")
    const project = parts[0]?.match(/^\[([^\]]+)\]$/)?.[1]
    if (!project || parts.length < 3) {
      throw new Error(`Cannot parse Playwright test listing: ${line}`)
    }

    const title = parts.slice(2).join(" › ")
    const known = timingData.tests[`${project}|${title}`]
    const weightMs =
      known?.medianMs ?? timingData.projectFallbackMs[project] ?? 10_000

    return { line, project, title, weightMs, timed: Boolean(known) }
  })

const specs = specsArgument === "all" ? null : specsArgument.split(",")
const inSpec = (line, spec) => line.includes(`/${spec}.spec.ts:`)
for (const spec of specs ?? []) {
  if (!listed.some(({ line }) => inSpec(line, spec)))
    throw new Error(`No @critical test in ${spec}.spec.ts`)
}
const tests = specs
  ? listed.filter(({ line }) => specs.some((spec) => inSpec(line, spec)))
  : listed

if (tests.length === 0) {
  throw new Error("Playwright test discovery found no @critical tests")
}

const titleCounts = new Map()
for (const test of tests) {
  titleCounts.set(test.title, (titleCounts.get(test.title) ?? 0) + 1)
}
const duplicateTitles = [...titleCounts]
  .filter(([, count]) => count > 1)
  .map(([title]) => title)
if (duplicateTitles.length > 0) {
  throw new Error(
    `Critical test titles must be unique for title-based sharding: ${duplicateTitles.join(", ")}`
  )
}

/**
 * Work a shard does beside its tests, which the planner cannot discover from the
 * test list, comes from the timings file as weight that shard has already
 * carried (see `planShards`).
 */
const reservedMs = specs ? {} : (timingData.reservedMs ?? {})
const totalMs = tests
  .map(({ weightMs }) => weightMs)
  .concat(Object.values(reservedMs))
  .reduce((sum, ms) => sum + ms, 0)
const shardCount = Math.min(
  maxShards,
  tests.length,
  Math.ceil(totalMs / SHARD_TARGET_MS)
)
const bins = planShards(tests, shardCount, reservedMs)

const assigned = bins.flatMap(({ tests: assignedTests }) => assignedTests)
const assignedLines = new Set(assigned.map(({ line }) => line))
if (assigned.length !== tests.length || assignedLines.size !== tests.length) {
  throw new Error(
    `Shard planning assigned ${assigned.length} unique tests from ${tests.length} discovered tests`
  )
}

const outputDirectory = resolve(
  process.env.CRITICAL_SHARD_OUTPUT_DIR ??
    resolve(repositoryRoot, "artifacts/e2e/critical-shards")
)
mkdirSync(outputDirectory, { recursive: true })

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

for (const bin of bins) {
  const titleAlternation = bin.tests
    .map(({ title }) => escapeRegex(title))
    .join("|")
  const grepPattern = `/(?:^| )(?:${titleAlternation})(?: @critical)?$/`
  const selected = spawnSync(
    pnpmCommand,
    [
      "exec",
      "playwright",
      "test",
      "--grep",
      grepPattern,
      "--list",
      "--reporter=list"
    ],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: { ...process.env, FORCE_COLOR: "0" }
    }
  )
  if (selected.error) throw selected.error
  if (selected.status !== 0) {
    process.stderr.write(selected.stderr ?? "")
    process.stderr.write(selected.stdout ?? "")
    throw new Error(
      `Playwright validation for shard ${bin.shard} exited with ${selected.status}`
    )
  }

  const selectedKeys = selected.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("["))
    .map((line) => {
      const parts = line.split(" › ")
      const project = parts[0]?.match(/^\[([^\]]+)\]$/)?.[1]
      const title = parts.slice(2).join(" › ")
      return `${project}|${title}`
    })
  const expectedKeys = new Set(
    bin.tests.map(({ project, title }) => `${project}|${title}`)
  )
  if (
    selectedKeys.length !== expectedKeys.size ||
    selectedKeys.some((key) => !expectedKeys.has(key))
  ) {
    throw new Error(
      `Playwright selected ${selectedKeys.length} tests for shard ${bin.shard}; expected ${expectedKeys.size}`
    )
  }

  const outputPath = resolve(outputDirectory, `critical-shard-${bin.shard}.txt`)
  writeFileSync(
    outputPath,
    `${bin.tests.map(({ line }) => line).join("\n")}\n`,
    "utf8"
  )
  writeFileSync(
    resolve(outputDirectory, `critical-shard-${bin.shard}.grep`),
    `${grepPattern}\n`,
    "utf8"
  )

  const usedBaseline = bin.tests.filter(({ timed }) => timed).length
  console.log(
    `Critical browser shard ${bin.shard}/${shardCount}: ${bin.tests.length} tests, ${(bin.weightMs / 1000).toFixed(1)}s estimated (${usedBaseline}/${bin.tests.length} with historical timings); Playwright selection verified.`
  )
}

/** Twenty tests without a timing once made one shard a minute longer than the rest. */
const untimed = tests.filter(({ timed }) => !timed)
if (untimed.length > 0) {
  console.log(
    `::warning title=Browser tests without a timing::${untimed.length} tests are planned with a guessed duration. Run pnpm e2e:timings on this run's results: ${untimed.map(({ title }) => title).join("; ")}`
  )
}

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `browser_shards=${JSON.stringify(bins.map(({ shard }) => shard))}\n`
  )
}
