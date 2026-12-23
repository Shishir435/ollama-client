import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const query = vi.hoisted(() => vi.fn())

vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: { getURL: (path: string) => `chrome-extension://x/${path}` },
    tabs: { query }
  }
}))

import { isChatTabOnScreen, queryCurrentPageTab } from "../current-page"

const CHAT = {
  id: 1,
  active: true,
  url: "chrome-extension://x/sidepanel.html?view=tab#chat=a",
  lastAccessed: 900
}

const withTabs = (tabs: Record<string, unknown>[]) =>
  query.mockImplementation(async ({ active }: { active?: boolean }) =>
    tabs.filter((tab) => !active || tab.active)
  )

const showAt = (path: string) => window.history.replaceState(null, "", path)

beforeEach(() => {
  query.mockReset()
})
afterEach(() => showAt("/"))

describe("queryCurrentPageTab", () => {
  it("is the active tab beside a page", async () => {
    showAt("/sidepanel.html")
    withTabs([
      { id: 2, active: true, url: "https://a.example/", lastAccessed: 1 },
      { id: 3, url: "https://b.example/", lastAccessed: 5 }
    ])

    await expect(queryCurrentPageTab()).resolves.toMatchObject({ id: 2 })
    expect(query).toHaveBeenCalledExactlyOnceWith({
      active: true,
      currentWindow: true
    })
  })

  it("is the chat tab, which cannot be read, for a panel beside one", async () => {
    showAt("/sidepanel.html")
    withTabs([CHAT, { id: 3, url: "https://b.example/", lastAccessed: 5 }])

    await expect(queryCurrentPageTab()).resolves.toMatchObject({ id: 1 })
  })

  it("is the web page last used in the window for a chat tab", async () => {
    showAt("/sidepanel.html?view=tab")
    withTabs([
      { id: 2, url: "https://a.example/", lastAccessed: 10 },
      CHAT,
      { id: 3, url: "https://b.example/", lastAccessed: 20 },
      { id: 4, url: "chrome-extension://x/options.html", lastAccessed: 30 },
      { id: 5, url: "chrome://settings/", lastAccessed: 40 }
    ])

    await expect(queryCurrentPageTab()).resolves.toMatchObject({ id: 3 })
    expect(query).toHaveBeenLastCalledWith({ currentWindow: true })
  })

  it.each([
    ["no web page is open", []],
    [
      "the browser does not date its tabs",
      [{ id: 2, url: "https://a.example/" }]
    ]
  ])("guesses no page when %s", async (_case, others) => {
    showAt("/sidepanel.html?view=tab")
    withTabs([CHAT, ...others])

    await expect(queryCurrentPageTab()).resolves.toMatchObject({ id: 1 })
  })
})

it("knows when a capture would show the chat", async () => {
  withTabs([CHAT])
  await expect(isChatTabOnScreen(7)).resolves.toBe(true)
  expect(query).toHaveBeenCalledWith({ active: true, windowId: 7 })
  withTabs([{ id: 2, active: true, url: "https://a.example/" }])
  await expect(isChatTabOnScreen(7)).resolves.toBe(false)
})
