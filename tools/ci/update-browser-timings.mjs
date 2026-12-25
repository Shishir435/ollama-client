#!/usr/bin/env node

/**
 * Records how long each critical browser test takes, which the shard planner
 * balances by. Downloads the results of recent CI runs and keeps the recorded
 * timing of any test they did not run. Needs a signed-in `gh`.
 * Usage: pnpm e2e:timings <run id> [run id ...]
 */
import { execFileSync } from "node:child_process"
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { mergeTimings } from "./lib/browser-timings.mjs"

const runs = process.argv.slice(2)
if (runs.length === 0 || runs.some((run) => !/^\d+$/.test(run)))
  throw new Error("Usage: pnpm e2e:timings <run id> [run id ...]")

const path = resolve(
  import.meta.dirname,
  "../benchmarks/critical-browser-test-timings.json"
)

/** Passing attempts only: a failed one lasts as long as its timeout. */
const durations = new Map()
const collect = (suite, parents) => {
  for (const spec of suite.specs ?? [])
    for (const test of spec.tests)
      for (const { status, duration } of test.results) {
        if (status !== "passed") continue
        const key = `${test.projectName}|${[...parents, spec.title].join(" › ")}`
        durations.set(key, [...(durations.get(key) ?? []), duration])
      }
  for (const child of suite.suites ?? [])
    collect(child, [...parents, child.title])
}

const directory = mkdtempSync(join(tmpdir(), "browser-timings-"))
try {
  for (const run of runs) {
    const target = join(directory, run)
    execFileSync(
      "gh",
      ["run", "download", run, "-p", "e2e-timings-shard-*", "-D", target],
      { stdio: "inherit" }
    )
    for (const artifact of readdirSync(target)) {
      const report = JSON.parse(
        readFileSync(join(target, artifact, "results.json"), "utf8")
      )
      for (const file of report.suites) collect(file, [])
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}

const previous = JSON.parse(readFileSync(path, "utf8"))
const next = {
  ...previous,
  provenance: {
    ...previous.provenance,
    workflowRuns: runs.length,
    recordedAt: new Date().toISOString().slice(0, 10)
  },
  ...mergeTimings(previous, durations)
}
writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`)
console.log(`${durations.size} tests timed from ${runs.length} runs.`)
