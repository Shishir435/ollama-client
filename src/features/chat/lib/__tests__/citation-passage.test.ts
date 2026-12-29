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

import { highlightPassage, pagePassage, passageText } from "../citation-passage"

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
      highlightPassage({ tabId: 5, title: "Inbox", texts: ["hello"] })
    ).resolves.toBe("ok")
  })

  it("reports a closed tab, denied access and a missing passage", async () => {
    mocks.get.mockRejectedValueOnce(new Error("No tab"))
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", texts: ["x"] })
    ).resolves.toBe("closed")
    mocks.access.mockResolvedValueOnce("blocked")
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", texts: ["x"] })
    ).resolves.toBe("denied")
    mocks.executeScript.mockResolvedValueOnce([{ result: false }])
    await expect(
      highlightPassage({ tabId: 5, title: "Inbox", texts: ["x"] })
    ).resolves.toBe("notFound")
  })
})

describe("a passage from a page edited since", () => {
  const kept = "The ferry leaves from the north pier every morning."
  const passage = pagePassage(
    "Inbox",
    `Tickets are sold on board for exactly nine euros.\n${kept}\nShort line`,
    "5"
  )!

  const showOn = async (page: string, wanted = passage) => {
    mocks.setting.mockResolvedValue(true)
    mocks.access.mockResolvedValue("ok")
    mocks.get.mockResolvedValue(tab)
    const find = vi.fn((text: string) => page.includes(text))
    vi.stubGlobal("find", find)
    vi.stubGlobal("location", { href: tab.url })
    mocks.executeScript.mockImplementation(async ({ func, args }) => [
      { result: func(...args) }
    ])
    try {
      return { result: await highlightPassage(wanted), find }
    } finally {
      vi.unstubAllGlobals()
    }
  }

  it("shows the first line the page still has", async () => {
    const { result, find } = await showOn(`Tickets are free. ${kept}`)
    expect(result).toBe("ok")
    expect(find).toHaveBeenLastCalledWith(kept, false, false, true)
  })

  it("tries later sentences when a footnote mark breaks the first", async () => {
    const shown = "The machine was 3.5 times faster than the one before it."
    const { result } = await showOn(
      shown,
      pagePassage(
        "Inbox",
        `Within weeks,90 Turing had specified a machine.91 ${shown}`,
        "5"
      )!
    )
    expect(result).toBe("ok")
  })

  it("does not settle for a line too short to be told apart", async () => {
    const { result } = await showOn("Short line")
    expect(result).toBe("notFound")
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
