import { renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { PendingFindPage } from "@/types/messaging"

type Watcher = Record<string, (change: { newValue?: PendingFindPage }) => void>

const storage = vi.hoisted(() => ({
  get: vi.fn(),
  remove: vi.fn(),
  watch: vi.fn(),
  unwatch: vi.fn()
}))
const isChatTab = vi.hoisted(() => vi.fn())
const getCurrent = vi.hoisted(() => vi.fn())

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStorageForKey: () => storage
}))
vi.mock("@/lib/chat-tab", () => ({ isChatTab }))
vi.mock("@/lib/browser-api", () => ({ browser: { windows: { getCurrent } } }))

import { useFindPageStore } from "../stores/find-page-store"
import { useFindPageRequest } from "../use-find-page-request"

const isOpen = () => useFindPageStore.getState().isOpen
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("useFindPageRequest", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    storage.get.mockResolvedValue(undefined)
    storage.remove.mockResolvedValue(undefined)
    isChatTab.mockReturnValue(false)
    getCurrent.mockResolvedValue({ id: 2 })
    useFindPageStore.setState({ isOpen: false })
  })

  it("opens for a request made while the panel was loading, once", async () => {
    storage.get.mockResolvedValue({ at: Date.now(), windowId: 2 })
    renderHook(() => useFindPageRequest())
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(storage.remove).toHaveBeenCalledWith("pending-find-page")
  })

  it("opens for a request made while the panel is open", async () => {
    renderHook(() => useFindPageRequest())
    const watcher: Watcher = storage.watch.mock.calls[0][0]
    watcher["pending-find-page"]({ newValue: { at: Date.now(), windowId: 2 } })
    await waitFor(() => expect(isOpen()).toBe(true))
  })

  it("leaves another window's request for that window's panel", async () => {
    storage.get.mockResolvedValue({ at: Date.now(), windowId: 7 })
    renderHook(() => useFindPageRequest())
    await settle()
    expect(isOpen()).toBe(false)
    expect(storage.remove).not.toHaveBeenCalled()
  })

  it("drops a request nobody took in time", async () => {
    storage.get.mockResolvedValue({ at: Date.now() - 60_000, windowId: 2 })
    renderHook(() => useFindPageRequest())
    await waitFor(() => expect(storage.remove).toHaveBeenCalled())
    expect(isOpen()).toBe(false)
  })

  it("never opens in a chat tab, which has no page beside it", async () => {
    isChatTab.mockReturnValue(true)
    storage.get.mockResolvedValue({ at: Date.now(), windowId: 2 })
    renderHook(() => useFindPageRequest())
    await settle()
    expect(isOpen()).toBe(false)
  })
})
