import { renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useTabContents, useTabFetchingStore } from "../use-tab-contents"

// Mock dependencies
/** Tab access is per chat; these tests keep reading the device setting. */
vi.mock("@/features/chat/hooks/use-chat-context-switch", async () => {
  const { useSetting } = await import("@/hooks/use-setting")
  const { SETTINGS } = await import("@/lib/storage/settings")
  return { useChatContextSwitch: () => useSetting(SETTINGS.TABS_ACCESS) }
})

vi.mock("@/features/tabs/hooks/use-open-tab", () => ({
  useOpenTabs: vi.fn()
}))

vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: vi.fn()
}))

vi.mock("@plasmohq/storage/hook", () => ({
  useStorage: vi.fn()
}))

vi.mock("@/lib/browser-api", () => ({
  browser: {
    tabs: {
      sendMessage: vi.fn()
    },
    scripting: {
      executeScript: vi.fn()
    }
  }
}))

import { useStorage } from "@plasmohq/storage/hook"
import { useOpenTabs } from "@/features/tabs/hooks/use-open-tab"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { browser } from "@/lib/browser-api"

describe("useTabContents", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useTabFetchingStore.setState(useTabFetchingStore.getInitialState(), true)

    // Default mocks
    vi.mocked(useOpenTabs).mockReturnValue({
      tabs: [],
      refreshTabs: vi.fn()
    })

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: [],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors: vi.fn()
    })

    vi.mocked(useStorage).mockReturnValue([
      false,
      vi.fn(),
      {
        setRenderValue: vi.fn(),
        setStoreValue: vi.fn(),
        remove: vi.fn(),
        isLoading: false
      }
    ])
  })

  it("should initialize with empty state", () => {
    const { result } = renderHook(() => useTabContents())

    expect(result.current.tabContents).toEqual({})
    expect(result.current.loadingIds).toEqual({})
  })

  it("should not fetch when no tabs are selected", () => {
    renderHook(() => useTabContents())

    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it("should fetch tab contents when tabs are selected", async () => {
    const setErrors = vi.fn()

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["123"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors
    })

    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "<p>Content</p>",
      title: "Test Page"
    })

    const { result } = renderHook(() => useTabContents())

    await waitFor(() => {
      expect(result.current.loadingIds[123]).toBeFalsy()
    })

    expect(result.current.tabContents[123]).toEqual({
      html: "<p>Content</p>",
      title: "Test Page"
    })
  })

  it("should handle fetch errors", async () => {
    const setErrors = vi.fn()

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["456"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors
    })

    vi.mocked(browser.tabs.sendMessage).mockRejectedValue(
      new Error("Fetch failed")
    )

    renderHook(() => useTabContents())

    await waitFor(() => {
      expect(setErrors).toHaveBeenCalledWith(
        expect.any(Function) // Now it uses functional update
      )
    })
  })

  it("records a failed read with no message as an error, never as empty", async () => {
    const setErrors = vi.fn()
    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["789"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors
    })
    vi.mocked(browser.tabs.sendMessage).mockRejectedValue(new Error(""))

    renderHook(() => useTabContents())

    await waitFor(() => expect(setErrors).toHaveBeenCalled())
    const errors = setErrors.mock.calls
      .map(([update]) => update)
      .reduce<Record<number, string>>((prev, update) => update(prev), {})
    expect(errors[789]).toBeTruthy()
    expect(errors[789]).toContain("right now")
  })

  it("should get tab title from open tabs", async () => {
    vi.mocked(useOpenTabs).mockReturnValue({
      tabs: [{ id: 789, title: "Open Tab Title" } as any],
      refreshTabs: vi.fn()
    })

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["789"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors: vi.fn()
    })

    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({
      html: "<p>Content</p>"
      // No title in response
    })

    const { result } = renderHook(() => useTabContents())

    await waitFor(() => {
      expect(result.current.tabContents[789]?.title).toBe("Open Tab Title")
    })
  })

  it("blocks Chrome Web Store tabs before manual content fetch", async () => {
    const setErrors = vi.fn()

    vi.mocked(useOpenTabs).mockReturnValue({
      tabs: [
        {
          id: 321,
          title: "Chrome Web Store",
          url: "https://chromewebstore.google.com/detail/example"
        } as any
      ],
      refreshTabs: vi.fn()
    })

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["321"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors
    })

    renderHook(() => useTabContents())

    await waitFor(() => {
      expect(setErrors).toHaveBeenCalledWith(expect.any(Function))
    })
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled()
  })
})
