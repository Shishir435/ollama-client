import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ chromium: true, getTab: vi.fn() }))
vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: { getURL: (path: string) => `chrome-extension://id/${path}` },
    tabs: { get: mocks.getTab }
  },
  isChromiumBased: () => mocks.chromium
}))

import { findSiteIcon } from "../site-icon"

const PAGE = "https://known.test/a?b=1&c=2"
const pageAskedFor = (address: string) =>
  new URL(address).searchParams.get("pageUrl")
const fetchIcon = vi.fn(async (address: string) => ({
  arrayBuffer: async () =>
    new Uint8Array(
      [PAGE, "https://home.test/"].includes(pageAskedFor(address) ?? "")
        ? [1, 2]
        : [0]
    ).buffer
}))

beforeEach(() => {
  mocks.chromium = true
  mocks.getTab.mockReset().mockRejectedValue(new Error("No tab"))
  fetchIcon.mockClear()
  vi.stubGlobal("fetch", fetchIcon)
})
afterEach(() => vi.unstubAllGlobals())

describe("findSiteIcon", () => {
  it("uses the browser's own store and asks no site", async () => {
    const icon = await findSiteIcon({ title: "Known", url: PAGE })

    expect(pageAskedFor(icon ?? "")).toBe(PAGE)
    for (const [address] of fetchIcon.mock.calls)
      expect(address).toMatch(/^chrome-extension:\/\/id\/_favicon\//)
  })

  it("finds none when the browser only has its globe", async () => {
    expect(
      await findSiteIcon({ title: "New", url: "https://new.test/" })
    ).toBeUndefined()
  })

  it("falls back to the icon of the site's home page", async () => {
    const icon = await findSiteIcon({
      title: "Deep",
      url: "https://home.test/deep/page?x=1"
    })
    expect(pageAskedFor(icon ?? "")).toBe("https://home.test/")
  })

  it("finds the page of a tab that still shows it", async () => {
    mocks.getTab.mockResolvedValue({ url: PAGE, title: "(3) Known" })
    expect(await findSiteIcon({ title: "Known", tabId: 7 })).toBeDefined()
    expect(await findSiteIcon({ title: "Another", tabId: 7 })).toBeUndefined()
  })

  it("takes the icon Firefox hands over, and never its address", async () => {
    mocks.chromium = false
    const favIconUrl = "data:image/png;base64,AA"
    mocks.getTab.mockResolvedValue({ url: PAGE, title: "Known", favIconUrl })
    const request = { title: "Known", url: PAGE, tabId: 7 }
    expect(await findSiteIcon(request)).toBe(favIconUrl)

    mocks.getTab.mockResolvedValue({
      url: PAGE,
      title: "Known",
      favIconUrl: "https://known.test/icon.png"
    })
    expect(await findSiteIcon(request)).toBeUndefined()
    expect(fetchIcon).not.toHaveBeenCalled()
  })

  it("finds none for pages that are not on the web", async () => {
    expect(
      await findSiteIcon({ title: "File", url: "file:///a.pdf" })
    ).toBeUndefined()
    expect(fetchIcon).not.toHaveBeenCalled()
  })
})
