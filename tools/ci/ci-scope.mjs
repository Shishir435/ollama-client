#!/usr/bin/env node

/**
 * Prints the jobs this run needs, as GitHub Actions outputs. Runs before any
 * install, on the merge commit of a pull request with its parents fetched.
 * Usage: node tools/ci/ci-scope.mjs [--full]
 */
import { execFileSync } from "node:child_process"
import { scopeOf } from "./lib/ci-scope.mjs"

const full = process.argv.includes("--full")
/** Without rename detection a moved file is listed under both of its paths. */
const files = full
  ? []
  : execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    )
      .split("\0")
      .filter(Boolean)

const scope = scopeOf(files, { full })
const shards = { all: [1, 2, 3, 4], affected: [1, 2], none: [1] }[scope.unit]
for (const [name, value] of Object.entries({
  full,
  ...scope,
  unit_shards: JSON.stringify(shards)
}))
  console.log(`${name}=${value}`)
