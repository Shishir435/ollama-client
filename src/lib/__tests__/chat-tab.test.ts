import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  getCurrent: vi.fn(),
  updateWindow: vi.fn(),
  getAllWindows: vi.fn(),
  getContexts: vi.fn(),
  runtime: {} as Record<string, unknown>,
  getViews: vi.fn()
}))

vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: mocks.runtime,
    extension: { getViews: mocks.getViews },
    tabs: {
      query: mocks.query,
      create: mocks.create,
      update: mocks.update,
      getCurrent: mocks.getCurrent
    },
    windows: { update: mocks.updateWindow, getAll: mocks.getAllWindows }
  }
}))

import {
  addressedChat,
  focusOwnTab,
  isChatInView,
  isChatTab,
  isChatTabUrl,
  isSidePanelOpen,
  openChatTab,
  takesHandoff
} from "../chat-tab"

const BASE = "chrome-extension://x/sidepanel.html"
const TAB = `${BASE}?view=tab`

const showAt = (path: string) => window.history.replaceState(null, "", path)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.runtime.getURL = (path: string) => `chrome-extension://x/${path}`
  mocks.runtime.getContexts = mocks.getContexts
  mocks.query.mockResolvedValue([])
  mocks.getContexts.mockResolvedValue([])
})

afterEach(() => showAt("/"))

describe("openChatTab", () => {
  it("opens the chat it was given in a new tab", async () => {
    await openChatTab("a b")

    expect(mocks.create).toHaveBeenCalledWith({ url: `${TAB}#chat=a%20b` })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it("focuses the open tab and shows the chat there", async () => {
    mocks.query.mockResolvedValue([
      { id: 1, windowId: 1, url: "https://example.com/" },
      { id: 2, windowId: 9, url: `${TAB}#chat=old` }
    ])

    await openChatTab("new")

    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(2, {
      active: true,
      url: `${TAB}#chat=new`
    })
    expect(mocks.updateWindow).toHaveBeenCalledWith(9, { focused: true })
  })

  it.each([undefined, "same"])(
    "leaves the tab's address alone when it already fits (%s)",
    async (sessionId) => {
      mocks.query.mockResolvedValue([
        { id: 2, windowId: 9, url: `${TAB}#chat=same` }
      ])

      await openChatTab(sessionId)

      expect(mocks.update).toHaveBeenCalledWith(2, { active: true })
    }
  )

  it("reuses a tab that is still loading", async () => {
    mocks.query.mockResolvedValue([{ id: 2, url: "", pendingUrl: TAB }])

    await openChatTab()

    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(2, { active: true })
  })

  it("opens one tab for a double click", async () => {
    const tabs: { id: number; url: string }[] = []
    mocks.query.mockImplementation(async () => [...tabs])
    mocks.create.mockImplementation(async ({ url }: { url: string }) => {
      await Promise.resolve()
      tabs.push({ id: 1, url })
    })

    await Promise.all([openChatTab("a"), openChatTab("a")])

    expect(mocks.create).toHaveBeenCalledOnce()
  })

  it("still opens after an attempt that failed", async () => {
    mocks.create.mockRejectedValueOnce(new Error("no window"))

    await expect(openChatTab("a")).rejects.toThrow("no window")
    await openChatTab("a")

    expect(mocks.create).toHaveBeenCalledTimes(2)
  })
})

describe("knowing where the chat is shown", () => {
  it("tells the tab from the side panel by its address", () => {
    showAt("/sidepanel.html#chat=a")
    expect(isChatTab()).toBe(false)
    expect(addressedChat()).toBeNull()

    showAt("/sidepanel.html?view=tab#chat=a%20b")
    expect(isChatTab()).toBe(true)
    expect(addressedChat()).toBe("a b")

    expect(isChatTabUrl(`${TAB}#chat=a`)).toBe(true)
    expect(isChatTabUrl(BASE)).toBe(false)
    expect(isChatTabUrl(undefined)).toBe(false)
  })

  it("finds an open side panel, in one window or in any", async () => {
    mocks.getContexts.mockResolvedValue([{ windowId: 3 }])

    await expect(isSidePanelOpen()).resolves.toBe(true)
    await expect(isSidePanelOpen(3)).resolves.toBe(true)
    await expect(isSidePanelOpen(4)).resolves.toBe(false)

    /** What Chrome reports for its own side panel. */
    mocks.getContexts.mockResolvedValue([{ windowId: -1 }])
    await expect(isSidePanelOpen(4)).resolves.toBe(true)
  })

  it("asks Firefox for its sidebar views", async () => {
    delete mocks.runtime.getContexts
    mocks.getViews.mockReturnValue([{}])

    await expect(isSidePanelOpen(3)).resolves.toBe(true)
    expect(mocks.getViews).toHaveBeenCalledWith({
      type: "sidebar",
      windowId: 3
    })
  })

  it("focuses the tab it runs in", async () => {
    mocks.getCurrent.mockResolvedValue({ id: 5, windowId: 6 })

    await focusOwnTab()

    expect(mocks.update).toHaveBeenCalledWith(5, { active: true })
    expect(mocks.updateWindow).toHaveBeenCalledWith(6, { focused: true })
  })
})

describe("takesHandoff", () => {
  const isWaiting = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    isWaiting.mockResolvedValue(true)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("is immediate in the side panel", async () => {
    showAt("/sidepanel.html")
    await expect(takesHandoff(isWaiting)).resolves.toBe(true)
    expect(mocks.getContexts).not.toHaveBeenCalled()
  })

  it.each([
    ["nothing took it", [], [], 700, true],
    ["a panel took it", [{ windowId: -1 }], [false], 700, false],
    [
      "a panel still loading took it",
      [{ windowId: -1 }],
      [true, false],
      3000,
      false
    ],
    ["the open panel left it alone", [{ windowId: 2 }], [], 3000, true]
  ])("waits in the tab: %s", async (_case, panels, waiting, ms, expected) => {
    showAt("/sidepanel.html?view=tab")
    mocks.getContexts.mockResolvedValue(panels)
    for (const answer of waiting) isWaiting.mockResolvedValueOnce(answer)
    if (waiting.at(-1) === false) isWaiting.mockResolvedValue(false)
    let taken: boolean | undefined
    void takesHandoff(isWaiting).then((result) => {
      taken = result
    })
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(taken).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(taken).toBe(expected)
  })
})

describe("isChatInView", () => {
  beforeEach(() => {
    mocks.getAllWindows.mockResolvedValue([{ id: 1, state: "normal" }])
  })

  it("counts nothing in a minimized window", async () => {
    mocks.getAllWindows.mockResolvedValue([
      { id: 1, state: "minimized" },
      { id: 2, state: "normal" }
    ])
    mocks.getContexts.mockResolvedValue([{ windowId: 1 }])
    mocks.query.mockResolvedValue([
      { id: 1, windowId: 1, url: TAB },
      { id: 2, windowId: 2, url: "https://example.com/" }
    ])
    expect(await isChatInView()).toBe(false)

    mocks.query.mockResolvedValue([{ id: 1, windowId: 2, url: TAB }])
    expect(await isChatInView()).toBe(true)
  })

  it("counts an open side panel", async () => {
    mocks.getContexts.mockResolvedValue([{ windowId: 1 }])

    expect(await isChatInView()).toBe(true)
  })

  it("counts a chat tab only while it is the one shown", async () => {
    mocks.query.mockResolvedValue([{ id: 1, windowId: 1, url: TAB }])
    expect(await isChatInView()).toBe(true)
    expect(mocks.query).toHaveBeenCalledWith({ active: true })

    mocks.query.mockResolvedValue([
      { id: 2, windowId: 1, url: "https://example.com/" }
    ])
    expect(await isChatInView()).toBe(false)
  })
})
