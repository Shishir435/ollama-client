import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { markPages } from "@/features/chat/lib/page-documents"
import { useSelectedTabsStore } from "@/features/tabs/stores/selected-tabs-store"
import { toast } from "@/hooks/use-toast"
import { browser } from "@/lib/browser-api"
import { identifyPage } from "@/lib/page-identity"
import { contextSwitchesSaved } from "../use-chat-context-switch"
import { useContextTabOptions } from "../use-context-tab-options"

const URL = "https://news.example/krill"
type Tab = { id: number; url: string; title: string }
const state = vi.hoisted(() => ({
  currentSessionId: "chat-1" as string | null,
  setSessionPagesStopped: vi.fn(async () => {}),
  readFrom: {} as Record<string, string>,
  open: [] as unknown[]
}))
vi.mock("@/lib/browser-api", () => ({ browser: { tabs: { get: vi.fn() } } }))
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => state },
  useChatSessions: () => ({ sessions: [], currentSessionId: null })
}))
vi.mock("@/features/tabs/hooks/use-tab-contents", () => ({
  readTabUrl: (id: string) => state.readFrom[id],
  useTabContents: () => ({
    tabContents: {},
    refreshSelectedTabContents: vi.fn()
  })
}))
vi.mock("@/features/tabs/hooks/use-tab-status-map", () => ({
  useTabStatusMap: () => () => ({})
}))
vi.mock("@/features/tabs/hooks/use-open-tab", () => ({
  useOpenTabs: () => ({ tabs: state.open, refreshTabs: vi.fn() })
}))

const krill: Tab = { id: 7, url: URL, title: "Krill" }
const cod: Tab = { id: 8, url: "https://news.example/cod", title: "Cod" }
const page = ({ url, title }: Tab) => identifyPage("chat-1", { url, title })
const none: never[] = []
const tabList = (excludedPatterns: string[] = none) =>
  renderHook(
    (props: { excludedPatterns: string[] }) =>
      useContextTabOptions({
        tabAccess: true,
        perSiteProfileList: none,
        ...props
      }),
    { initialProps: { excludedPatterns } }
  )
const selected = () => useSelectedTabsStore.getState().selectedTabIds

beforeEach(() => {
  vi.clearAllMocks()
  state.currentSessionId = "chat-1"
  state.readFrom = { 7: URL }
  state.open = [krill, cod]
  state.setSessionPagesStopped.mockResolvedValue()
  useSelectedTabsStore.setState({ selectedTabIds: ["7"] })
  vi.mocked(browser.tabs.get).mockImplementation(async (id) => {
    const tab = (state.open as Tab[]).find((open) => open.id === id)
    if (!tab) throw new Error("No tab")
    return tab as never
  })
})

describe("a tab the user unticks", () => {
  it("stops its page, both as read and as it is now", async () => {
    const moved = { ...krill, url: "https://news.example/eel", title: "Eel" }
    state.open = [moved, cod]
    const { result } = tabList()
    act(() => result.current.toggleTab("7"))
    expect(selected()).toEqual([])
    await contextSwitchesSaved()
    expect(state.setSessionPagesStopped.mock.calls).toEqual([
      [
        "chat-1",
        {
          pages: [
            await identifyPage("chat-1", { url: URL }),
            await page(moved)
          ],
          tabIds: ["7"],
          stopped: true
        }
      ]
    ])
  })

  it("is allowed again when ticked", async () => {
    const { result } = tabList()
    act(() => result.current.toggleTab("8"))
    await contextSwitchesSaved()
    expect(state.setSessionPagesStopped.mock.calls).toEqual([
      ["chat-1", { pages: [await page(cod)], tabIds: ["8"], stopped: false }]
    ])
  })

  it("counts for every tab the list header clears", async () => {
    useSelectedTabsStore.setState({ selectedTabIds: ["7", "8"] })
    const { result } = tabList()
    act(() => result.current.toggleAllVisible())
    await contextSwitchesSaved()
    expect(state.setSessionPagesStopped).toHaveBeenCalledWith(
      "chat-1",
      expect.objectContaining({ tabIds: ["7", "8"], stopped: true })
    )
  })

  it("says so when the choice could not be saved", async () => {
    state.setSessionPagesStopped.mockRejectedValue(new Error("disk full"))
    const { result } = tabList()
    act(() => result.current.toggleTab("7"))
    await contextSwitchesSaved()
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it("records nothing in a chat that has not started", async () => {
    state.currentSessionId = null
    const { result } = tabList()
    act(() => result.current.toggleTab("7"))
    await contextSwitchesSaved()
    expect(selected()).toEqual([])
    expect(state.setSessionPagesStopped).not.toHaveBeenCalled()
  })
})

describe("a selection the app drops", () => {
  it.each([
    [
      "the tab closed",
      (rerender: (props: { excludedPatterns: string[] }) => void) => {
        state.open = [cod]
        rerender({ excludedPatterns: none })
      }
    ],
    [
      "its site was excluded",
      (rerender: (props: { excludedPatterns: string[] }) => void) =>
        rerender({ excludedPatterns: ["news\\.example"] })
    ]
  ])("is no untick: %s", async (_name, change) => {
    const { rerender } = tabList()
    expect(selected()).toEqual(["7"])
    act(() => change(rerender))
    expect(selected()).toEqual([])
    await contextSwitchesSaved()
    expect(state.setSessionPagesStopped).not.toHaveBeenCalled()
  })
})

describe("sending a page again", () => {
  const document = { id: "7", title: "Krill", content: "text" }

  it("allows it again", async () => {
    const marked = await markPages("chat-1", [document])
    expect(marked).toEqual([{ ...document, page: await page(krill) }])
    expect(state.setSessionPagesStopped.mock.calls).toEqual([
      ["chat-1", { pages: [await page(krill)], stopped: false }]
    ])
  })

  it("allows a page added for a summary, which no tab is ticked for", async () => {
    useSelectedTabsStore.setState({ selectedTabIds: [] })
    await markPages("chat-1", [document], { id: "7", url: URL } as never)
    expect(state.setSessionPagesStopped).toHaveBeenCalledTimes(1)
  })

  it("keeps an untick made while the message was being prepared", async () => {
    useSelectedTabsStore.setState({ selectedTabIds: [] })
    await markPages("chat-1", [document])
    expect(state.setSessionPagesStopped).not.toHaveBeenCalled()
  })
})
