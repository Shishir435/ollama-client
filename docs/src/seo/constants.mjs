import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { resolveSiteUrl } from "./site-url.mjs"

const findAppPackageJson = () => {
  const startDirs = [
    process.cwd(),
    dirname(fileURLToPath(import.meta.url))
  ].map((dir) => resolve(dir))

  for (const startDir of startDirs) {
    let currentDir = startDir

    while (true) {
      const packagePath = join(currentDir, "package.json")

      if (existsSync(packagePath)) {
        const candidate = JSON.parse(readFileSync(packagePath, "utf-8"))
        if (candidate.name === "ollama-client") {
          return {
            path: packagePath,
            packageJson: candidate
          }
        }
      }

      const parentDir = dirname(currentDir)
      if (parentDir === currentDir) break
      currentDir = parentDir
    }
  }

  throw new Error("Could not find root ollama-client package.json")
}

const appPackage = findAppPackageJson()
const appRoot = dirname(appPackage.path)

const loadEnvFile = (path) => {
  if (!existsSync(path)) return

  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)\s*$/)
    if (!match || process.env[match[1]] !== undefined) continue

    process.env[match[1]] = match[2].replace(/^["']|["']$/g, "")
  }
}

for (const envPath of [
  join(appRoot, ".env"),
  join(appRoot, ".env.local"),
  join(appRoot, "docs/.env"),
  join(appRoot, "docs/.env.local")
]) {
  loadEnvFile(envPath)
}

export const APP_VERSION = appPackage.packageJson.version

export const SITE_URL = resolveSiteUrl()

/**
 * True on a deploy that is not production.
 * Preview HTML and robots.txt use this flag to control indexing and crawling.
 */
export const IS_NON_PRODUCTION_DEPLOY = Boolean(
  process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production"
)

export const SITE_TITLE = "Ollama Client"

export const REPO_URL = "https://github.com/Shishir435/ollama-client"

export const CONTACT_EMAIL = "shishirchaurasiya435@gmail.com"

export const AUTHOR_NAME = "Shishir Chaurasiya"

export const AUTHOR_URL = "https://www.shishirchaurasiya.in/"

export const SITE_DESCRIPTION =
  "Free, open-source AI sidebar for any web page. Use Ollama, LM Studio, llama.cpp or your own API key in Chrome, Edge, Brave and Firefox."

export const LANDING_TITLE =
  "Ollama Client — Ollama browser extension and local AI sidebar"

export const LANDING_DESCRIPTION =
  "Ask about any web page from your browser sidebar with the model you choose: Ollama, LM Studio, llama.cpp or your own API key. Free and open source."

export const KEYWORDS =
  "ollama browser extension, ai sidebar, local ai sidebar, ai side panel, chat with page, local llm browser extension, chrome extension for ollama, lm studio browser extension, open webui alternative, local ai assistant, offline ai browser, private ai chat, local rag, self-hosted ai, firefox extension, llama.cpp, vllm, localai, koboldcpp, openai compatible, open source"
