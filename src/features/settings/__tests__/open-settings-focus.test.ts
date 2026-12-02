import { beforeEach, describe, expect, it, vi } from "vitest"
import { openSettingsFocus } from "../open-settings-focus"

const browser = vi.hoisted(() => ({ openOptionsInTab: vi.fn() }))

vi.mock("@/lib/browser-api", () => ({
  openOptionsInTab: browser.openOptionsInTab,
  runtime: { getURL: (path: string) => `chrome-extension://id/${path}` }
}))

const opened = () =>
  new URL(browser.openOptionsInTab.mock.calls.at(-1)![0] as string)

describe("openSettingsFocus", () => {
  beforeEach(() => browser.openOptionsInTab.mockClear())

  it("carries the failed provider along with the control to focus", async () => {
    await openSettingsFocus("provider-test-connection", {
      providerId: "custom:openai:lab"
    })

    const url = opened()
    expect(url.searchParams.get("focus")).toBe("provider-test-connection")
    expect(url.searchParams.get("provider")).toBe("custom:openai:lab")
    expect(url.searchParams.get("tab")).toBeTruthy()
  })

  it("names no provider when none is given", async () => {
    await openSettingsFocus("provider-test-connection")
    expect(opened().searchParams.has("provider")).toBe(false)
  })
})
