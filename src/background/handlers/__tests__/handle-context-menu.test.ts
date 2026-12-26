import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// Use vi.hoisted to create mocks
const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  remove: vi.fn(),
  addListener: vi.fn(),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  createTab: vi.fn().mockResolvedValue(undefined),
  manifestVersion: 3,
  openSidePanel: vi.fn().mockResolvedValue(undefined),
  getMessage: vi.fn((key: string) =>
    key === "askSelectionMenu" ? "Ask Ollama Client about this" : ""
  ),
  i18n: undefined as unknown
}))
mocks.i18n = { getMessage: mocks.getMessage }

// Mock browser API
vi.mock("@/lib/browser-api", () => ({
  browser: {
    contextMenus: {
      create: mocks.create,
      remove: mocks.remove,
      onClicked: {
        addListener: mocks.addListener
      }
    },
    runtime: {
      lastError: undefined,
      sendMessage: mocks.sendMessage,
      getManifest: () => ({ manifest_version: mocks.manifestVersion }),
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`)
    },
    get i18n() {
      return mocks.i18n
    },
    tabs: {
      create: mocks.createTab,
      query: vi.fn().mockResolvedValue([])
    },
    sidePanel: {
      open: mocks.openSidePanel
    }
  }
}))

describe("handle-context-menu", () => {
  let clickListener: any
  let menuItemsAtStartup: unknown[] = []

  beforeAll(async () => {
    vi.resetModules()
    const { initializeContextMenu } = await import("../handle-context-menu")
    initializeContextMenu()

    // Capture the listener immediately after initialization
    if (mocks.addListener.mock.calls.length > 0) {
      clickListener = mocks.addListener.mock.calls[0][0]
    }
    /** The old item is removed before the new one is created. */
    await new Promise((resolve) => setTimeout(resolve, 0))
    menuItemsAtStartup = mocks.create.mock.calls.map(([item]) => item)
  })

  beforeEach(() => {
    mocks.sendMessage.mockClear()
    mocks.createTab.mockClear()
    mocks.openSidePanel.mockClear()
  })

  it("titles the context menu from the extension's localized messages", () => {
    expect(menuItemsAtStartup).toContainEqual({
      id: "add-to-local-llm-client",
      title: "Ask Ollama Client about this",
      contexts: ["selection"]
    })
  })

  describe("menu title without a localized message", () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

    it("falls back to the default-locale title when the catalog returns nothing", async () => {
      const { initializeContextMenu } = await import("../handle-context-menu")
      mocks.create.mockClear()
      mocks.getMessage.mockReturnValueOnce("")
      initializeContextMenu()
      await flush()

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Ask Ollama Client about this" })
      )
    })

    it("does not throw when the i18n API is absent", async () => {
      const { initializeContextMenu } = await import("../handle-context-menu")
      mocks.create.mockClear()
      mocks.i18n = undefined
      try {
        initializeContextMenu()
        await flush()
      } finally {
        mocks.i18n = { getMessage: mocks.getMessage }
      }

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Ask Ollama Client about this" })
      )
    })
  })

  it.each([
    [3, "action"],
    [2, "browser_action"]
  ])(
    "adds Open in tab to the toolbar button's menu on manifest v%i",
    async (version, context) => {
      const { initializeContextMenu } = await import("../handle-context-menu")
      mocks.create.mockClear()
      mocks.manifestVersion = version
      initializeContextMenu()
      await new Promise((resolve) => setTimeout(resolve, 0))
      mocks.manifestVersion = 3

      expect(mocks.create).toHaveBeenCalledWith({
        id: "open-chat-in-tab",
        title: "Open chat in tab",
        contexts: [context]
      })
    }
  )

  it("opens the chat tab from the toolbar button's menu, not the panel", async () => {
    await clickListener(
      { menuItemId: "open-chat-in-tab" },
      { windowId: 123, id: 456 }
    )

    expect(mocks.createTab).toHaveBeenCalledWith({
      url: "chrome-extension://test/sidepanel.html?view=tab"
    })
    expect(mocks.openSidePanel).not.toHaveBeenCalled()
  })

  it("opens the panel and asks it to search the page that was right-clicked", async () => {
    expect(menuItemsAtStartup).toContainEqual(
      expect.objectContaining({
        id: "find-on-this-page",
        title: "Find on this page",
        contexts: ["page"]
      })
    )
    const done = clickListener(
      { menuItemId: "find-on-this-page" },
      { id: 4, windowId: 2, url: "https://example.com/" }
    )
    /** Before anything is awaited, or the browser refuses to open it. */
    expect(mocks.openSidePanel).toHaveBeenCalledWith({ windowId: 2, tabId: 4 })
    await done
    const { setPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    expect(setPlasmoStoredValue).toHaveBeenCalledWith("pending-find-page", {
      at: expect.any(Number),
      windowId: 2
    })
  })

  it("opens no panel over text selected in the chat tab itself", async () => {
    await clickListener(
      {
        menuItemId: "add-to-local-llm-client",
        selectionText: "an earlier answer"
      },
      {
        windowId: 123,
        id: 456,
        url: "chrome-extension://test/sidepanel.html?view=tab#chat=a"
      }
    )

    expect(mocks.openSidePanel).not.toHaveBeenCalled()
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ text: "an earlier answer" })
      })
    )
  })

  it("should register click listener", () => {
    expect(clickListener).toBeDefined()
    expect(typeof clickListener).toBe("function")
  })

  it("should handle context menu click with selection text", async () => {
    const mockInfo = {
      menuItemId: "add-to-local-llm-client",
      selectionText: "test selection"
    }

    const mockTab = {
      windowId: 123,
      id: 456
    }

    await clickListener(mockInfo, mockTab)

    expect(mocks.openSidePanel).toHaveBeenCalledWith({
      windowId: 123,
      tabId: 456
    })
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      type: "add-selection-to-chat",
      payload: expect.objectContaining({
        kind: "quote",
        text: "test selection"
      }),
      fromBackground: true
    })
  })

  it("should not process click if menuItemId does not match", async () => {
    const mockInfo = {
      menuItemId: "different-menu-id",
      selectionText: "test selection"
    }

    await clickListener(mockInfo, { windowId: 123 })

    expect(mocks.openSidePanel).not.toHaveBeenCalled()
    expect(mocks.sendMessage).not.toHaveBeenCalled()
  })

  it("should not process click if no selection text", async () => {
    const mockInfo = {
      menuItemId: "add-to-local-llm-client",
      selectionText: ""
    }

    await clickListener(mockInfo, { windowId: 123 })

    expect(mocks.openSidePanel).not.toHaveBeenCalled()
    expect(mocks.sendMessage).not.toHaveBeenCalled()
  })

  it("should handle click without tab", async () => {
    const mockInfo = {
      menuItemId: "add-to-local-llm-client",
      selectionText: "test selection"
    }

    await clickListener(mockInfo, undefined)

    expect(mocks.openSidePanel).not.toHaveBeenCalled()
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      type: "add-selection-to-chat",
      payload: expect.objectContaining({
        kind: "quote",
        text: "test selection"
      }),
      fromBackground: true
    })
  })

  it("should handle click without windowId", async () => {
    const mockInfo = {
      menuItemId: "add-to-local-llm-client",
      selectionText: "test selection"
    }

    await clickListener(mockInfo, { windowId: undefined })

    expect(mocks.openSidePanel).not.toHaveBeenCalled()
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      type: "add-selection-to-chat",
      payload: expect.objectContaining({
        kind: "quote",
        text: "test selection"
      }),
      fromBackground: true
    })
  })

  it("opens the chat tab when the side panel cannot open", async () => {
    mocks.openSidePanel.mockRejectedValueOnce(new Error("gesture required"))

    const mockInfo = {
      menuItemId: "add-to-local-llm-client",
      selectionText: "test selection"
    }

    await clickListener(mockInfo, { windowId: 123, id: 456 })

    expect(mocks.openSidePanel).toHaveBeenCalledWith({
      windowId: 123,
      tabId: 456
    })
    await vi.waitFor(() =>
      expect(mocks.createTab).toHaveBeenCalledWith({
        url: "chrome-extension://test/sidepanel.html?view=tab"
      })
    )
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      type: "add-selection-to-chat",
      payload: expect.objectContaining({
        kind: "quote",
        text: "test selection"
      }),
      fromBackground: true
    })
  })

  it("should accept legacy context menu id", async () => {
    const mockInfo = {
      menuItemId: "add-to-ollama-client",
      selectionText: "legacy selection"
    }

    await clickListener(mockInfo, { windowId: 321, id: 654 })

    expect(mocks.openSidePanel).toHaveBeenCalledWith({
      windowId: 321,
      tabId: 654
    })
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      type: "add-selection-to-chat",
      payload: expect.objectContaining({
        kind: "quote",
        text: "legacy selection"
      }),
      fromBackground: true
    })
  })
})
