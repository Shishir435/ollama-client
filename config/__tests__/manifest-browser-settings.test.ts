import { describe, expect, it } from "vitest"
import config from "../../wxt.config"

type ManifestFn = (env: {
  browser: string
  command: string
  manifestVersion: number
  mode: string
}) => {
  browser_specific_settings?: { gecko?: { id?: string } }
}

const manifestFor = (browser: string) =>
  (config.manifest as unknown as ManifestFn)({
    browser,
    command: "build",
    manifestVersion: browser === "firefox" ? 2 : 3,
    mode: "production"
  })

describe("browser-specific manifest settings", () => {
  it.each(["chrome", "edge"])(
    "keeps the Firefox add-on ID out of the %s package",
    (browser) => {
      const manifest = manifestFor(browser)
      expect(manifest).not.toHaveProperty("browser_specific_settings")
      expect(JSON.stringify(manifest)).not.toContain("@gmail.com")
    }
  )

  it("keeps the published add-on ID in the Firefox package", () => {
    expect(manifestFor("firefox").browser_specific_settings?.gecko?.id).toBe(
      "shishirchaurasiya435@gmail.com"
    )
  })
})
