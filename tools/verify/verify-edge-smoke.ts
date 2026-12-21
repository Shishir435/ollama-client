#!/usr/bin/env tsx

/**
 * Run the Edge smoke specs against an existing production Chromium build,
 * inside Docker so the host needs no Edge install.
 * Usage: pnpm build && pnpm e2e:edge
 * The first run downloads Edge into the image. Remove the image to update it.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")
if (!existsSync(resolve(root, "build/chrome-mv3-prod/manifest.json"))) {
  throw new Error("Missing build/chrome-mv3-prod. Run: pnpm build")
}

const { version } = JSON.parse(
  readFileSync(
    resolve(root, "node_modules/@playwright/test/package.json"),
    "utf8"
  )
) as { version: string }
const image = `ollama-client/edge-smoke:${version}`
const artifacts = resolve(root, "artifacts/e2e")
mkdirSync(artifacts, { recursive: true })

const docker = (...args: string[]): void => {
  const result = spawnSync("docker", args, { cwd: root, stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

docker(
  "build",
  "--platform=linux/amd64",
  `--build-arg=PLAYWRIGHT_VERSION=${version}`,
  `--tag=${image}`,
  "--file=tools/verify/edge-smoke.Dockerfile",
  "tools/verify"
)
docker(
  "run",
  "--rm",
  "--init",
  "--platform=linux/amd64",
  "--ipc=host",
  "--cpus=4",
  `--volume=${root}:/repo:ro`,
  `--volume=${artifacts}:/repo/artifacts/e2e`,
  image,
  "node",
  "node_modules/@playwright/test/cli.js",
  "test",
  "--config=e2e/edge/playwright.config.ts",
  ...process.argv.slice(2)
)
