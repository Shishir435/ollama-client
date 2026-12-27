import path from "node:path"
import { defineConfig } from "vitest/config"

const repository = path.resolve(import.meta.dirname, "../../..")
const version = process.env.QUALITY_SOURCE ?? repository

export default defineConfig({
  root: repository,
  server: { fs: { strict: false } },
  test: {
    globals: true,
    environment: "happy-dom",
    environmentOptions: {
      happyDOM: {
        settings: {
          fetch: {
            disableSameOriginPolicy: true
          }
        }
      }
    },
    setupFiles: [path.join(version, "src/test/setup.ts")],
    include: ["tools/benchmarks/answer-quality/quality.bench.ts"],
    pool: "forks",
    testTimeout: 3_600_000
  },
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${path.join(version, "src")}/` },
      {
        find: /^@ollama-client\/([^/]+)\/(.+)$/,
        replacement: `${path.join(version, "packages")}/$1/src/$2.ts`
      },
      {
        find: /^@ollama-client\/([^/]+)$/,
        replacement: `${path.join(version, "packages")}/$1/src/index.ts`
      }
    ]
  }
})
