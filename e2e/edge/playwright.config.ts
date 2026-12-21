import { defineConfig } from "@playwright/test"

/**
 * Runs the production Chromium build in Microsoft Edge. Kept apart from the
 * main config so the Chromium gates never look for an Edge install. Start it
 * with `pnpm e2e:edge`; the longer timeouts allow for amd64 emulation.
 */
export default defineConfig({
  testDir: "..",
  testMatch: [
    "chromium/critical/__tests__/install-and-boot.spec.ts",
    "chromium/critical/__tests__/chat-browser-context.spec.ts",
    "edge/__tests__/*.spec.ts"
  ],
  outputDir: "../../artifacts/e2e/edge",
  workers: 2,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  projects: [
    {
      name: "edge",
      metadata: {
        browserChannel: "msedge",
        extensionBuildPath: "build/chrome-mv3-prod"
      }
    }
  ]
})
