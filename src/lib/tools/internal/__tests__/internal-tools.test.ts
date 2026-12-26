import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"
import { MESSAGE_KEYS } from "@/lib/constants"
import {
  runRecentHistory,
  runSearchBookmarks
} from "../browser-knowledge-tools"
import { currentTabDefinition, runCurrentTab } from "../current-tab-tool"
import { runFileSearch } from "../file-search-tool"
import { createInternalToolSource } from "../internal-tool-source"
import { runListTabs } from "../list-tabs-tool"
import { runReadTab } from "../read-tab-tool"
import { runListTabGroups, runReadTabGroup } from "../tab-group-tools"
import { clearTabContentCache } from "../tab-utils"

const pageSwitch = vi.hoisted(() => ({ on: true }))
vi.mock("@/application/context/chat-context-switches", () => ({
  readChatContextSwitch: vi.fn(async (_sessionId: unknown, key: string) =>
    key === "tabs" ? pageSwitch.on : true
  )
}))

vi.mock("@/lib/browser-api", () => ({
  browser: {
    tabs: { get: vi.fn(), query: vi.fn(), sendMessage: vi.fn() },
    bookmarks: { search: vi.fn() },
    history: { search: vi.fn() },
    sessions: { getRecentlyClosed: vi.fn(), getDevices: vi.fn() },
    scripting: { executeScript: vi.fn() }
  },
  supportsAlarms: vi.fn(() => true),
  supportsBookmarks: vi.fn(() => true),
  supportsHistory: vi.fn(() => true),
  supportsSessions: vi.fn(() => true),
  supportsSyncedSessions: vi.fn(() => true),
  supportsTabGroups: vi.fn(() => true)
}))

vi.mock("@/lib/permissions", () => ({
  hasPermission: vi.fn()
}))

vi.mock("@/lib/browser-tab-groups", () => ({
  getTabGroupsAvailability: vi.fn(),
  listAvailableBrowserTabGroups: vi.fn(),
  listBrowserTabGroups: vi.fn()
}))

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn()
}))

vi.mock("@/application/context/rag/rag-pipeline", () => ({
  retrieveContextEnhanced: vi.fn(),
  formatEnhancedResults: vi.fn()
}))

// Isolate the tab tools from storage-backed exclusion resolution.
vi.mock("@/contents/url-filter", () => ({
  resolveExcludedUrlPatterns: vi.fn(async () => []),
  urlMatchesAny: vi.fn(() => false)
}))

import {
  formatEnhancedResults,
  retrieveContextEnhanced
} from "@/application/context/rag/rag-pipeline"
import { browser, supportsTabGroups } from "@/lib/browser-api"
import {
  getTabGroupsAvailability,
  listAvailableBrowserTabGroups,
  listBrowserTabGroups
} from "@/lib/browser-tab-groups"
import { hasPermission } from "@/lib/permissions"
import { getPlasmoStoredValue } from "@/lib/plasmo-global-storage"

const ctx = {
  retrievalPolicy: {
    memoryEnabled: true,
    ragEnabled: true,
    groundedOnlyMode: false,
    fileIds: ["test-file"]
  }
}

describe("current_tab tool", () => {
  /** Having read "Open dialog", gpt-6-luna answered "The dialog is open." */
  it("tells the model a label it reads is a control, not an effect", () => {
    expect(currentTabDefinition.description).toContain(
      "a label such as 'Open dialog' is a control on the page"
    )
  })

  afterEach(() => {
    clearTabContentCache()
    vi.resetAllMocks()
  })

  it("returns the extracted page text with the tab as a source", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Docs", url: "https://x.test" }
    ] as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "page body",
      title: "Docs"
    } as never)

    const result = await runCurrentTab({}, ctx)
    expect(result.content).toContain("page body")
    expect(result.sources?.[0].id).toMatch(/^browser-read:/)
    expect(result.content).toContain(String(result.sources?.[0].id))
    expect(result.content).toContain('"documentIdentity":"unavailable"')
    expect(result.content).toContain('"observationTime":"unavailable"')
    expect(result.content).not.toContain('"validity":"current"')
    expect(result.sources?.[0]).toMatchObject({
      title: "Docs",
      url: "https://x.test"
    })
  })

  it("reads an embedded frame with the page, and leaves it out when the user asked", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Docs", url: "https://x.test" }
    ] as never)
    vi.mocked(browser.scripting.executeScript).mockResolvedValue([
      { frameId: 0 },
      { frameId: 5 }
    ] as never)
    vi.mocked(browser.tabs.sendMessage).mockImplementation((async (
      _tab: number,
      _message: unknown,
      options: { frameId?: number }
    ) =>
      options?.frameId === 5
        ? { success: true, html: "PRIVATE-CANARY", title: "W" }
        : { success: true, html: "page body", title: "Docs" }) as never)

    const plain = await runCurrentTab({}, ctx)
    expect(plain.content).toContain("page body")
    expect(plain.content).toContain("PRIVATE-CANARY")

    const excluded = await runCurrentTab({ excludeEmbeddedFrames: true }, ctx)
    expect(excluded.content).toContain("page body")
    expect(excluded.content).not.toContain("PRIVATE-CANARY")
  })

  it("asks the page for every link's address only when told to", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 21, title: "Links", url: "https://links.test" }
    ] as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "body",
      title: "Links"
    } as never)

    await runCurrentTab({}, ctx)
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      21,
      { type: MESSAGE_KEYS.BROWSER.GET_PAGE_CONTENT },
      { frameId: 0 }
    )
    await runCurrentTab({ includeLinks: true }, ctx)
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      21,
      expect.objectContaining({ allLinks: true }),
      { frameId: 0 }
    )
  })

  it("reads the tab the side panel sent rather than the last focused window", async () => {
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 12,
      title: "Pull request",
      url: "https://git.test/pr/1"
    } as never)
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Other window", url: "https://x.test" }
    ] as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "diff body",
      title: "Pull request"
    } as never)

    const result = await runCurrentTab({}, { browserTabId: 12 })
    expect(browser.tabs.get).toHaveBeenCalledWith(12)
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      12,
      expect.anything(),
      {
        frameId: 0
      }
    )
    expect(result.sources?.[0]).toMatchObject({
      title: "Pull request",
      url: "https://git.test/pr/1"
    })
  })

  it("errors cleanly when there is no active tab", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([] as never)
    const result = await runCurrentTab({}, ctx)
    expect(result.isError).toBe(true)
  })

  it("injects the content script and retries when there is no receiver", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Vid", url: "https://youtube.test" }
    ] as never)
    // First send fails (stale tab); after injection the retry succeeds.
    vi.mocked(browser.tabs.sendMessage)
      .mockRejectedValueOnce(new Error("Receiving end does not exist"))
      .mockResolvedValueOnce({ html: "transcript", title: "Vid" } as never)
    vi.mocked(browser.scripting.executeScript).mockResolvedValue([] as never)

    const result = await runCurrentTab({}, ctx)
    // Second call is the all-frames pass that reaches embedded documents.
    expect(browser.scripting.executeScript).toHaveBeenCalledTimes(2)
    expect(result.content).toContain("transcript")
  })

  it("reuses cached tab content when the tab URL and title are unchanged", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Docs", url: "https://docs.test" }
    ] as never)
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 7,
      title: "Docs",
      url: "https://docs.test"
    } as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "cached body",
      title: "Docs"
    } as never)

    const first = await runCurrentTab({}, ctx)
    const second = await runCurrentTab({}, ctx)

    expect(first.content).toContain("cached body")
    expect(second.content).toContain("cached body")
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1)
  })

  it("bypasses cached tab content when force is true", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Docs", url: "https://docs.test" }
    ] as never)
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 7,
      title: "Docs",
      url: "https://docs.test"
    } as never)
    vi.mocked(browser.tabs.sendMessage)
      .mockResolvedValueOnce({ html: "old body", title: "Docs" } as never)
      .mockResolvedValueOnce({ html: "fresh body", title: "Docs" } as never)

    const first = await runCurrentTab({}, ctx)
    const second = await runCurrentTab({ force: true }, ctx)

    expect(first.content).toContain("old body")
    expect(second.content).toContain("fresh body")
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(2)
  })

  it("returns a clean error when the injected content script retry fails", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Loading", url: "https://example.test" }
    ] as never)
    vi.mocked(browser.tabs.sendMessage)
      .mockRejectedValueOnce(new Error("Receiving end does not exist"))
      .mockRejectedValueOnce(new Error("Tab is navigating"))
    vi.mocked(browser.scripting.executeScript).mockResolvedValue([] as never)

    const result = await runCurrentTab({}, ctx)
    expect(browser.scripting.executeScript).toHaveBeenCalledTimes(1)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("Tab is navigating")
  })

  it("errors clearly on a restricted internal page", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Settings", url: "chrome://settings", active: true }
    ] as never)
    const result = await runCurrentTab({}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("internal pages")
    // Never attempts to read a page it can't access.
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it.each([
    "https://chromewebstore.google.com/detail/example",
    "https://microsoftedge.microsoft.com/addons/detail/example",
    "https://microsoftedge.microsoft.com/"
  ])("errors clearly on %s without injecting", async (url) => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 7, title: "Ollama Client", url, active: true }
    ] as never)

    const result = await runCurrentTab({}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("extension stores")
    expect(result.content).toContain("Do not retry")
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
    expect(browser.scripting.executeScript).not.toHaveBeenCalled()
  })
})

describe("list_tabs tool", () => {
  afterEach(() => {
    clearTabContentCache()
    vi.resetAllMocks()
  })

  it("lists readable tabs and skips browser-internal/store pages", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 1, title: "Wiki", url: "https://wiki.test", active: true },
      { id: 2, title: "Vid", url: "https://youtube.test" },
      { id: 3, title: "Settings", url: "chrome://settings" },
      {
        id: 4,
        title: "Chrome Web Store",
        url: "https://chromewebstore.google.com/detail/example"
      }
    ] as never)

    const result = await runListTabs({}, ctx)
    expect(result.content).toContain("id=1")
    expect(result.content).toContain("(active)")
    expect(result.content).toContain("id=2")
    expect(result.content).not.toContain("chrome://settings")
    expect(result.content).not.toContain("Chrome Web Store")
  })
})

describe("tab group tools", () => {
  afterEach(() => {
    clearTabContentCache()
    vi.resetAllMocks()
  })

  const groups = [
    {
      id: 4,
      title: "Research",
      tabs: [
        {
          id: 11,
          title: "Docs",
          url: "https://docs.test",
          active: false
        },
        {
          id: 12,
          title: "Notes",
          url: "https://notes.test",
          active: false
        }
      ],
      skipped: 1
    }
  ]

  it("lists readable browser tab groups", async () => {
    vi.mocked(getTabGroupsAvailability).mockResolvedValue("available")
    vi.mocked(listAvailableBrowserTabGroups).mockResolvedValue(groups)

    const result = await runListTabGroups({}, ctx)

    expect(result.content).toContain("groupId=4")
    expect(result.content).toContain("Research")
    expect(result.content).toContain("skipped=1")
  })

  it("reads readable tabs from a tab group", async () => {
    vi.mocked(getTabGroupsAvailability).mockResolvedValue("available")
    vi.mocked(listAvailableBrowserTabGroups).mockResolvedValue(groups)
    vi.mocked(browser.tabs.get).mockImplementation(
      async (id) =>
        ({
          id,
          title: id === 11 ? "Docs" : "Notes",
          url: id === 11 ? "https://docs.test" : "https://notes.test"
        }) as never
    )
    vi.mocked(browser.tabs.sendMessage)
      .mockResolvedValueOnce({ html: "docs body", title: "Docs" } as never)
      .mockResolvedValueOnce({ html: "notes body", title: "Notes" } as never)

    const result = await runReadTabGroup({ groupId: 4 }, ctx)

    expect(result.content).toContain("Tab group: Research")
    expect(result.content).toContain("docs body")
    expect(result.content).toContain("notes body")
    expect(result.content).toContain("Skipped 1")
    expect(result.sources).toHaveLength(2)
  })

  it("reports permission state before listing groups", async () => {
    vi.mocked(getTabGroupsAvailability).mockResolvedValue("permission")

    const result = await runListTabGroups({}, ctx)

    expect(result.isError).toBe(true)
    expect(result.content).toContain("Settings > Permissions")
    expect(listAvailableBrowserTabGroups).not.toHaveBeenCalled()
    expect(listBrowserTabGroups).not.toHaveBeenCalled()
  })

  it("returns an error if tab groups fail after availability is confirmed", async () => {
    vi.mocked(getTabGroupsAvailability).mockResolvedValue("available")
    vi.mocked(listAvailableBrowserTabGroups).mockRejectedValue(
      new Error("permission revoked")
    )

    const result = await runListTabGroups({}, ctx)

    expect(result.isError).toBe(true)
    expect(result.content).toContain("permission revoked")
  })

  it("exposes tab-group tools when supported even before permission is granted", async () => {
    vi.mocked(supportsTabGroups).mockReturnValue(true)
    vi.mocked(hasPermission).mockResolvedValue(false)

    const source = createInternalToolSource()
    const names = (await source.listTools()).map((tool) => tool.name)

    expect(names).toContain("list_tab_groups")
    expect(names).toContain("read_tab_group")
  })
})

describe("read_tab tool", () => {
  afterEach(() => {
    clearTabContentCache()
    vi.resetAllMocks()
  })

  const openTabs = [
    { id: 1, title: "Wiki", url: "https://wiki.test", active: true },
    {
      id: 2,
      title: "Theo video",
      url: "https://youtube.test/watch",
      active: false
    }
  ]

  it("reads a tab matched by a title/url query", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "video transcript",
      title: "Theo video"
    } as never)

    const result = await runReadTab({ query: "youtube" }, ctx)
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      2,
      expect.anything(),
      {
        frameId: 0
      }
    )
    expect(result.content).toContain("video transcript")
  })

  it("reads a tab by explicit id", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "wiki body",
      title: "Wiki"
    } as never)

    const result = await runReadTab({ tabId: 1 }, ctx)
    expect(result.content).toContain("wiki body")
  })

  it("reads a tab by string id from a model tool call", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "video transcript",
      title: "Theo video"
    } as never)

    const result = await runReadTab({ tabId: "2" }, ctx)
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      2,
      expect.anything(),
      {
        frameId: 0
      }
    )
    expect(result.content).toContain("video transcript")
  })

  it("bypasses cached read_tab content when force is true", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 2,
      title: "Theo video",
      url: "https://youtube.test/watch"
    } as never)
    vi.mocked(browser.tabs.sendMessage)
      .mockResolvedValueOnce({
        html: "old transcript",
        title: "Theo video"
      } as never)
      .mockResolvedValueOnce({
        html: "fresh transcript",
        title: "Theo video"
      } as never)

    const first = await runReadTab({ tabId: 2 }, ctx)
    const second = await runReadTab({ tabId: 2, force: true }, ctx)

    expect(first.content).toContain("old transcript")
    expect(second.content).toContain("fresh transcript")
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(2)
  })

  it("errors instead of reading the active tab when a model uses a stale tab id", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)

    const result = await runReadTab({ tabId: 999 }, ctx)
    expect(result.isError).toBe(true)
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
    expect(result.content).toContain("Tab id 999 is no longer open")
    expect(result.content).toContain("Call list_tabs")
    expect(result.content).toContain("id=1: Wiki")
  })

  it("errors cleanly when a stale id has no current readable tabs", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      {
        id: 7,
        title: "Docs",
        url: "https://docs.test",
        active: false
      }
    ] as never)

    const result = await runReadTab({ tabId: 999 }, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("current readable tabs")
    expect(result.content).toContain("id=7: Docs")
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it("errors with the open-tab list when nothing matches", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)
    const result = await runReadTab({ query: "nonexistent" }, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("Wiki")
  })

  it("requires a tabId or query", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue(openTabs as never)
    const result = await runReadTab({}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("current_tab")
  })

  it("explains rather than reads when the target is an internal page", async () => {
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 9, title: "Extensions", url: "chrome://extensions", active: false }
    ] as never)
    const result = await runReadTab({ tabId: 9 }, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain("internal pages")
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
  })
})

describe("internal tool registry", () => {
  afterEach(() => vi.resetAllMocks())

  it("does not offer the consumable selection handoff as a model tool", async () => {
    const source = createInternalToolSource()
    const tools = await source.listTools()

    expect(tools.map((tool) => tool.name)).not.toContain("selected_text")
  })

  it("rejects a stale selected_text call without reading the handoff", async () => {
    vi.mocked(getPlasmoStoredValue).mockResolvedValue("pending composer quote")
    const result = await createInternalToolSource().callTool(
      "selected_text",
      {},
      ctx
    )

    expect(result.isError).toBe(true)
    expect(result.content).toBe("Unknown internal tool: selected_text")
    expect(getPlasmoStoredValue).not.toHaveBeenCalled()
  })

  it("refuses a page-reading tool for a chat with its Page switch off", async () => {
    pageSwitch.on = false
    const result = await createInternalToolSource().callTool(
      "current_tab",
      {},
      { ...ctx, sessionId: "chat-1" }
    )
    pageSwitch.on = true
    expect(result).toEqual({
      content: "Page access is switched off for this chat.",
      isError: true
    })
    expect(browser.tabs.query).not.toHaveBeenCalled()
  })
})

describe("browser knowledge tools", () => {
  afterEach(() => vi.resetAllMocks())

  it("returns recent browser history with the requested limit", async () => {
    vi.mocked(hasPermission).mockResolvedValue(true)
    vi.mocked(browser.history.search).mockResolvedValue([
      {
        id: "1",
        title: "Docs",
        url: "https://docs.test",
        lastVisitTime: 1710000000000,
        visitCount: 2
      }
    ] as never)

    const result = await runRecentHistory({ limit: 10 }, ctx)

    expect(browser.history.search).toHaveBeenCalledWith({
      text: "",
      maxResults: 10
    })
    expect(result.content).toContain("Recent browser history")
    expect(result.content).toContain("Docs")
    expect(result.sources?.[0]).toMatchObject({
      title: "Docs",
      url: "https://docs.test"
    })
  })

  it("reports unavailable history when permission is off", async () => {
    vi.mocked(hasPermission).mockResolvedValue(false)

    const result = await runRecentHistory({ limit: 10 }, ctx)

    expect(result.isError).toBe(true)
    expect(result.content).toContain("permission is not granted")
    expect(browser.history.search).not.toHaveBeenCalled()
  })

  it("searches bookmarks by query", async () => {
    vi.mocked(hasPermission).mockResolvedValue(true)
    vi.mocked(browser.bookmarks.search).mockResolvedValue([
      { id: "b1", title: "Saved Docs", url: "https://docs.test" }
    ] as never)

    const result = await runSearchBookmarks({ query: "docs", limit: 5 }, ctx)

    expect(browser.bookmarks.search).toHaveBeenCalledWith("docs")
    expect(result.content).toContain("Matching bookmarks")
    expect(result.content).toContain("Saved Docs")
  })

  it("reports unavailable bookmarks when permission is off", async () => {
    vi.mocked(hasPermission).mockResolvedValue(false)

    const result = await runSearchBookmarks({ query: "docs", limit: 5 }, ctx)

    expect(result.isError).toBe(true)
    expect(result.content).toContain("permission is not granted")
    expect(browser.bookmarks.search).not.toHaveBeenCalled()
  })
})

describe("file_search tool", () => {
  /** Returned from here, the mock would count as cleanup and be called later. */
  beforeEach(() => {
    vi.mocked(getPlasmoStoredValue).mockResolvedValue(true)
  })
  afterEach(() => vi.resetAllMocks())

  it("searches documents only (type: file) and formats results", async () => {
    vi.mocked(retrieveContextEnhanced).mockResolvedValue([
      { document: { metadata: { fileId: "test-file" } } }
    ] as never)
    vi.mocked(formatEnhancedResults).mockReturnValue({
      documents: [],
      formattedContext: "<doc>found</doc>",
      sources: [{ id: 1, title: "report.pdf", content: "abc", score: 1 }]
    } as never)

    const result = await runFileSearch({ query: "budget" }, ctx)
    expect(retrieveContextEnhanced).toHaveBeenCalledWith("budget", {
      type: "file",
      fileId: ["test-file"],
      includeMemory: false,
      signal: undefined
    })
    expect(result.content).toBe("<doc>found</doc>")
    expect(result.sources?.[0].title).toBe("report.pdf")
  })

  it("rejects an empty query", async () => {
    const result = await runFileSearch({ query: "  " }, ctx)
    expect(result.isError).toBe(true)
    expect(retrieveContextEnhanced).not.toHaveBeenCalled()
  })

  it("reports no matches without erroring", async () => {
    vi.mocked(retrieveContextEnhanced).mockResolvedValue([] as never)
    const result = await runFileSearch({ query: "x" }, ctx)
    expect(result.isError).toBeUndefined()
    expect(result.content).toContain("No matching documents")
  })
})
