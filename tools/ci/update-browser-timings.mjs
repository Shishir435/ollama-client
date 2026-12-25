#!/usr/bin/env node

/**
 * Records how long each critical browser test takes, which the shard planner
 * balances by. Downloads the results of a few recent CI runs that ran every
 * browser test, and needs a signed-in `gh`.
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

const runs = process.argv.slice(2)
if (runs.length === 0 || runs.some((run) => !/^\d+$/.test(run)))
  throw new Error("Usage: pnpm e2e:timings <run id> [run id ...]")

const path = resolve(
  import.meta.dirname,
  "../benchmarks/critical-browser-test-timings.json"
)
const median = (values) =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)]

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

const byProject = new Map()
const tests = Object.fromEntries(
  [...durations]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, values]) => {
      const medianMs = Math.round(median(values))
      const project = key.split("|")[0]
      byProject.set(project, [...(byProject.get(project) ?? []), medianMs])
      return [key, { medianMs, sampleCount: values.length }]
    })
)
const previous = JSON.parse(readFileSync(path, "utf8"))
const next = {
  ...previous,
  provenance: {
    ...previous.provenance,
    workflowRuns: runs.length,
    recordedAt: new Date().toISOString().slice(0, 10)
  },
  projectFallbackMs: Object.fromEntries(
    [...byProject].map(([project, values]) => [project, median(values)])
  ),
  tests
}
writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`)
console.log(
  `${Object.keys(tests).length} tests timed from ${runs.length} runs.`
)
