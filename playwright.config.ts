import { defineConfig } from "@playwright/test"

const chromiumProject = (
  name: string,
  testMatch: string,
  extensionBuildPath: string
) => ({
  name,
  testMatch,
  metadata: { extensionBuildPath }
})

export default defineConfig({
  testDir: "./e2e/chromium",
  outputDir: "artifacts/e2e/test-results",
  /**
   * Every test launches its own browser with its own profile and its own
   * servers on free ports, so tests in one file can share a machine. Two
   * workers on four cores took the suite from 295s to 192s; a third saved six
   * seconds more and left nothing spare for a slow runner.
   */
  fullyParallel: true,
  workers: process.env.CI ? 2 : 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: {
    timeout: 10_000
  },
  reporter: [
    ["list"],
    ["html", { outputFolder: "artifacts/e2e/html", open: "never" }],
    /**
     * Per-test durations, retries included, written on every run. The HTML
     * report is only uploaded when something failed, which left a slow green
     * gate with nothing to read afterwards but the job's own total.
     */
    ["json", { outputFile: "artifacts/e2e/results.json" }]
  ],
  // The extension fixture launches its own persistent context so profiles can
  // survive full browser restarts. It therefore owns trace, screenshot, and
  // video capture instead of relying on Playwright's `use` context.
  projects: [
    chromiumProject(
      "chromium-production",
      "**/install-and-boot.spec.ts",
      "build/chrome-mv3-prod"
    ),
    chromiumProject(
      "chromium-chat",
      "**/chat-*.spec.ts",
      "build/chrome-mv3-prod"
    ),
    chromiumProject(
      "chromium-persistence",
      "**/persistence.spec.ts",
      "build/chrome-mv3-benchmark"
    ),
    chromiumProject(
      "chromium-provider-streaming",
      "**/provider-streaming.spec.ts",
      "build/chrome-mv3-benchmark"
    )
  ]
})
