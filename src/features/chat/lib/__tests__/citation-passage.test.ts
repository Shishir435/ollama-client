import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  query: vi.fn(),
  executeScript: vi.fn(),
  update: vi.fn(),
  windowsUpdate: vi.fn(),
  access: vi.fn(),
  setting: vi.fn()
}))

vi.mock("@/lib/browser-api", () => ({
  browser: {
    tabs: { get: mocks.get, query: mocks.query, update: mocks.update },
    scripting: { executeScript: mocks.executeScript },
    windows: { update: mocks.windowsUpdate }
  }
}))
vi.mock("@/lib/browser-tab-access", () => ({
  classifyTabAccess: mocks.access
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: mocks.setting
}))
vi.mock("@/lib/storage/content-policy-settings", () => ({
  TAB_ACCESS_SETTING: "tab-access"
}))

import { highlightPassage, passageText } from "../citation-passage"

const tab = {
  id: 5,
  title: "(3) Inbox",
  url: "https://mail.example.com/",
  windowId: 1
}

describe("highlightPassage", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.setting.mockResolvedValue(true)
    mocks.access.mockResolvedValue("ok")
    mocks.get.mockResolvedValue(tab)
    mocks.executeScript.mockResolvedValue([{ result: true }])
  })

  it("matches a tab whose title gained an unread-count prefix", async () => {
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", text: "hello" })
    ).resolves.toBe("ok")
  })

  it("reports a closed tab, denied access and a missing passage", async () => {
    mocks.get.mockRejectedValueOnce(new Error("No tab"))
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", text: "x" })
    ).resolves.toBe("closed")
    mocks.access.mockResolvedValueOnce("blocked")
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", text: "x" })
    ).resolves.toBe("denied")
    mocks.executeScript.mockResolvedValueOnce([{ result: false }])
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", text: "x" })
    ).resolves.toBe("notFound")
  })
})

describe("passageText", () => {
  it("takes one line, without the marks added for headings and lists", () => {
    expect(
      passageText(
        "## Tides\n\n- The harbour gate closes an hour before high water.\n- Next"
      )
    ).toBe("The harbour gate closes an hour before high water.")
    expect(passageText("## Tides\n\nShort")).toBe("Tides")
  })

  it("takes a single value from a table row", () => {
    expect(
      passageText("| Gate | Rule |\n| --- | --- |\n| North | Closed at night |")
    ).toBe("Closed at night")
  })
})
