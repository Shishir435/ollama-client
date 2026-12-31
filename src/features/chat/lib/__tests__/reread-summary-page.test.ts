import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  access: vi.fn(),
  tab: vi.fn(),
  tabsOn: true
}))

vi.mock("@/lib/tools/internal/tab-utils", () => ({
  requestPageContentWithRecovery: mocks.request
}))
vi.mock("@/lib/browser-api", async (original) => {
  const actual = await original<typeof import("@/lib/browser-api")>()
  return {
    ...actual,
    browser: {
      ...actual.browser,
      tabs: { ...actual.browser.tabs, get: mocks.tab }
    }
  }
})
vi.mock("@/lib/browser-tab-access", async (original) => ({
  ...(await original<typeof import("@/lib/browser-tab-access")>()),
  classifyTabAccess: mocks.access
}))
vi.mock("@/lib/storage/setting-access", async (original) => ({
  ...(await original<typeof import("@/lib/storage/setting-access")>()),
  readSetting: async () => mocks.tabsOn
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  contextSwitchesSaved: async () => undefined
}))

import { chatInputStore } from "../../stores/chat-input-store"
import { rereadSummaryPage } from "../summary-page"

const PAGE = {
  id: "7",
  title: "Harbour news",
  url: "https://harbour.example/",
  content: "One story",
  read: { percent: 40, whole: false }
}
const WHOLE = {
  success: true,
  html: "Every story",
  read: { percent: 100, whole: true }
}

beforeEach(() => {
  mocks.tabsOn = true
  mocks.access.mockReset().mockResolvedValue("ok")
  mocks.request.mockReset().mockResolvedValue(WHOLE)
  mocks.tab.mockReset().mockResolvedValue({ url: PAGE.url, incognito: false })
  chatInputStore.setState({
    stagedSummaryPage: PAGE,
    pageReadRequest: undefined,
    summaryPageFeedback: undefined
  })
})

afterEach(() => vi.useRealTimers())

describe("rereadSummaryPage", () => {
  it("replaces the staged text, from that page only and without scrolling it", async () => {
    await rereadSummaryPage("whole")
    expect(mocks.request).toHaveBeenCalledWith(
      7,
      "read",
      expect.objectContaining({
        expectedUrl: PAGE.url,
        alreadyScrolled: true,
        wholePage: true
      })
    )
    const state = chatInputStore.getState()
    expect(state.stagedSummaryPage).toMatchObject({
      title: "Harbour news",
      content: "Every story",
      read: { percent: 100, whole: true }
    })
    expect(state.pageReadRequest).toBeUndefined()
  })

  it("keeps the staged text when the page cannot be read again", async () => {
    mocks.request.mockRejectedValue(new Error("The tab changed"))
    await rereadSummaryPage("whole")
    const state = chatInputStore.getState()
    expect(state.stagedSummaryPage).toBe(PAGE)
    expect(state.summaryPageFeedback?.messageKey).toBe(
      "tabs.read_issue.tab_reload"
    )
    expect(state.pageReadRequest).toBeUndefined()
  })

  it("lets a send go on when the page never answers", async () => {
    vi.useFakeTimers()
    mocks.request.mockReturnValue(new Promise(() => undefined))
    const reread = rereadSummaryPage("whole")
    await vi.advanceTimersByTimeAsync(29_000)
    expect(chatInputStore.getState().pageReadRequest).toBeDefined()
    await vi.advanceTimersByTimeAsync(1_000)
    await reread
    const state = chatInputStore.getState()
    expect(state.pageReadRequest).toBeUndefined()
    expect(state.stagedSummaryPage).toBe(PAGE)
    expect(mocks.request.mock.calls[0][2].signal.aborted).toBe(true)
  })

  it("does not put another page's text under this page's name", async () => {
    mocks.tab.mockResolvedValue({ url: `${PAGE.url}next`, incognito: false })
    await rereadSummaryPage("whole")
    const state = chatInputStore.getState()
    expect(state.stagedSummaryPage).toBe(PAGE)
    expect(state.summaryPageFeedback?.messageKey).toBe(
      "tabs.read_issue.tab_reload"
    )
  })

  it("drops the new text when the site was excluded while it was read", async () => {
    mocks.access.mockResolvedValueOnce("ok").mockResolvedValue("excluded")
    await rereadSummaryPage("whole")
    const state = chatInputStore.getState()
    expect(mocks.request).toHaveBeenCalledOnce()
    expect(state.stagedSummaryPage).toBe(PAGE)
    expect(state.summaryPageFeedback?.messageKey).toBe(
      "welcome.prompts.summarize.excluded"
    )
  })

  it("does not bring back a page removed while it was read", async () => {
    mocks.request.mockImplementation(async () => {
      chatInputStore.setState({
        stagedSummaryPage: undefined,
        pageReadRequest: undefined
      })
      return WHOLE
    })
    await rereadSummaryPage("whole")
    expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
  })

  it("reads nothing once page access is off or the site is excluded", async () => {
    mocks.tabsOn = false
    await rereadSummaryPage("whole")
    mocks.tabsOn = true
    mocks.access.mockResolvedValue("excluded")
    await rereadSummaryPage("whole")
    expect(mocks.request).not.toHaveBeenCalled()
    expect(chatInputStore.getState().stagedSummaryPage).toBe(PAGE)
  })
})
