#!/usr/bin/env node

/**
 * Runs the unit tests a change can affect: those that import a changed file,
 * and those that read the repository from disk, which no import shows.
 * Usage: node tools/ci/run-affected-tests.mjs <base commit> [shard/count]
 */
import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")
const [base, shardArgument = "1/1"] = process.argv.slice(2)
const [shard, count] = shardArgument.split("/").map(Number)
if (!base || !(shard >= 1 && shard <= count))
  throw new Error("Usage: run-affected-tests.mjs <base commit> [shard/count]")

const vitest = resolve(root, "node_modules/vitest/vitest.mjs")
const READS_REPOSITORY =
  /node:fs|node:child_process|import\.meta\.(glob|url|dirname)|process\.cwd|\?raw/

const affected = JSON.parse(
  execFileSync(
    process.execPath,
    [vitest, "list", "--filesOnly", "--json", "--changed", base],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
).map(({ file }) => file.slice(root.length + 1))

const reading = execFileSync("git", ["ls-files", "src", "config", "packages"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024
})
  .split("\n")
  .filter(
    (file) =>
      /\.(test|spec)\.tsx?$/.test(file) &&
      READS_REPOSITORY.test(readFileSync(resolve(root, file), "utf8"))
  )

const files = [...new Set([...affected, ...reading])]
  .sort()
  .filter((_, index) => index % count === shard - 1)
console.log(
  `${affected.length} affected and ${reading.length} repository-reading test files; ${files.length} in shard ${shard}/${count}.`
)
const { status } = spawnSync(
  process.execPath,
  [vitest, "run", "--testTimeout=30000", ...files],
  { cwd: root, stdio: "inherit" }
)
process.exit(status ?? 1)
