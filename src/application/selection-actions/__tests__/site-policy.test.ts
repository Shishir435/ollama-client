import { describe, expect, it } from "vitest"
import { selectionActionsEnabledForUrl } from "../site-policy"

describe("selectionActionsEnabledForUrl", () => {
  const config = (
    selectionActionsEnabled: boolean,
    siteOverrides: Record<string, { selectionActionsEnabled?: boolean }> = {}
  ) => ({ selectionActionsEnabled, siteOverrides })

  it("follows the global switch without an override", () => {
    expect(selectionActionsEnabledForUrl(config(true), "https://a.test/")).toBe(
      true
    )
    expect(
      selectionActionsEnabledForUrl(config(false), "https://a.test/")
    ).toBe(false)
  })

  it("lets a site override turn one host off, ignoring www", () => {
    const cfg = config(true, { "a.test": { selectionActionsEnabled: false } })
    expect(selectionActionsEnabledForUrl(cfg, "https://www.a.test/p")).toBe(
      false
    )
    expect(selectionActionsEnabledForUrl(cfg, "https://b.test/p")).toBe(true)
  })

  it("ignores an override that does not mention selection actions", () => {
    const cfg = config(true, { "a.test": {} })
    expect(selectionActionsEnabledForUrl(cfg, "https://a.test/")).toBe(true)
  })
})
