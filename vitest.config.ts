import path from "node:path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

const COVERAGE_MODE = process.argv.includes("--coverage")
const COVERAGE_SHARD = process.env.VITEST_COVERAGE_SHARD === "true"
const COVERAGE_TEST_TIMEOUT_MS = 30_000

const THREAD_TEST_PATTERNS = [
  "src/features/chat/hooks/__tests__/use-embedding-migration.test.ts",
  "src/lib/__tests__/backup-service.test.ts",
  "src/lib/persistence/**/__tests__/*.{test,spec}.{ts,tsx}",
  "src/lib/repositories/__tests__/{chat-history-facade,sqlite-chat-history}.test.ts",
  "src/lib/sqlite/**/__tests__/*.{test,spec}.{ts,tsx}",
  "src/lib/storage/__tests__/{backup-import-transaction,provider-migration}.test.ts"
]

/**
 * Tests in a file run in a new random order each time, so one that only passes
 * after another fails here instead of hiding. In CI the run id is the seed:
 * every shard shares it and a rerun repeats the order.
 */
const RANDOM_ORDER = {
  shuffle: { tests: true },
  seed: Number(process.env.GITHUB_RUN_ID) || undefined
}

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: "happy-dom",
    setupFiles: ["./src/test/setup.ts"],
    sequence: RANDOM_ORDER,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          /**
           * Process isolation on every Node version, not a VM pool. A
           * `vmThreads` context splits the realm: `DOMException` is not an
           * `Error`, `structuredClone` and fake-indexeddb hand back typed
           * arrays from another realm, and the context's `atob` rejects
           * whitespace the WHATWG one strips. Code correct in a browser then
           * fails, and Node 22 and Node 24 (CI) disagree on the same commit.
           */
          pool: "forks",
          maxWorkers: COVERAGE_MODE ? 4 : 6,
          testTimeout: COVERAGE_MODE ? COVERAGE_TEST_TIMEOUT_MS : 5_000,
          include: [
            "src/**/*.{test,spec}.{ts,tsx}",
            "config/**/*.{test,spec}.ts"
          ],
          exclude: THREAD_TEST_PATTERNS
        }
      },
      {
        extends: true,
        test: {
          name: "persistence",
          pool: "threads",
          maxWorkers: COVERAGE_MODE ? 4 : 6,
          testTimeout: COVERAGE_MODE ? COVERAGE_TEST_TIMEOUT_MS : 5_000,
          include: THREAD_TEST_PATTERNS
        }
      },
      {
        test: {
          name: "packages",
          environment: "node",
          sequence: RANDOM_ORDER,
          maxWorkers: COVERAGE_MODE ? 4 : 6,
          testTimeout: COVERAGE_MODE ? COVERAGE_TEST_TIMEOUT_MS : 5_000,
          include: ["packages/*/src/**/*.test.ts"]
        }
      }
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html", "lcov"],
      include: ["src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.{test,spec}.{ts,tsx}",
        "packages/*/src/**/*.{test,spec}.{ts,tsx}",
        "src/**/__tests__/**",
        "packages/*/src/**/__tests__/**",
        "src/**/*.d.ts",
        "packages/*/src/**/*.d.ts",
        // Browser composition roots are executed only inside packaged
        // extensions. Counting them as unit-test misses obscures the logic
        // coverage beneath them; the browser gates own these files instead.
        "src/entrypoints/**",
        "src/contents/index.ts",
        "src/contents/debug-init.ts",
        "src/lib/persistence/chat-db-worker.ts",
        "src/spike/**"
      ],
      // A shard cannot satisfy global thresholds alone. Its V8 data is stored
      // in the blob report, then the merge job applies these floors to the
      // complete cross-shard coverage map.
      thresholds: COVERAGE_SHARD
        ? undefined
        : {
            // Preserve the gate for the previously measured TypeScript code.
            "**/*.ts": {
              branches: 67,
              functions: 75,
              lines: 80,
              statements: 78
            },
            // React was previously omitted. Enforce its measured baseline
            // separately so adding it cannot dilute the existing TS gate.
            // 2026-08-31: branches 41.19, functions 44.42,
            // lines 47.96, statements 46.47 (%).
            "**/*.tsx": {
              branches: 41,
              functions: 44,
              lines: 47,
              statements: 46
            }
          }
    }
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src")
    }
  }
})
