import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const storage = vi.hoisted(() => ({ set: vi.fn() }))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }))
vi.mock("@/lib/tools/web-search", () => ({
  setWebSearchConfig: async (update: (current: unknown) => unknown) => {
    const next = update(current)
    if (next) await storage.set(next)
  }
}))

import {
  flushWebSearchKeyRemoval,
  KEY_REMOVAL_UNDO_MS,
  queueWebSearchKeyRemoval,
  undoWebSearchKeyRemoval
} from "../web-search-key-removal"

const stored = {
  provider: "brave",
  apiKey: "brave-key",
  apiKeysByProvider: { brave: "brave-key", tavily: "tavily-key" }
}

let current: typeof stored

describe("web search key removal", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    current = stored
    storage.set.mockReset()
  })
  afterEach(() => {
    undoWebSearchKeyRemoval()
    vi.useRealTimers()
  })

  it("removes only that provider's key once the Undo window closes", async () => {
    queueWebSearchKeyRemoval("brave")
    await vi.advanceTimersByTimeAsync(KEY_REMOVAL_UNDO_MS)
    expect(storage.set).toHaveBeenCalledWith({
      provider: "brave",
      apiKey: "",
      apiKeysByProvider: { tavily: "tavily-key" }
    })
  })

  it("keeps the key on Undo", async () => {
    queueWebSearchKeyRemoval("brave")
    undoWebSearchKeyRemoval()
    await vi.advanceTimersByTimeAsync(KEY_REMOVAL_UNDO_MS)
    await flushWebSearchKeyRemoval()
    expect(storage.set).not.toHaveBeenCalled()
  })

  it("commits early when the page goes away, whatever the form did", async () => {
    queueWebSearchKeyRemoval("brave")
    window.dispatchEvent(new Event("pagehide"))
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(KEY_REMOVAL_UNDO_MS)
    expect(storage.set).toHaveBeenCalledOnce()
  })

  it("removes the key of a provider that is not in use, and no other", async () => {
    current = { ...stored, provider: "tavily", apiKey: "tavily-key" }
    queueWebSearchKeyRemoval("brave")
    await flushWebSearchKeyRemoval()
    expect(storage.set).toHaveBeenCalledWith({
      provider: "tavily",
      apiKey: "tavily-key",
      apiKeysByProvider: { tavily: "tavily-key" }
    })
  })

  it("tells the user when the removal could not be written", async () => {
    storage.set.mockRejectedValueOnce(new Error("quota"))
    const onFailure = vi.fn()
    queueWebSearchKeyRemoval("brave", onFailure)
    await flushWebSearchKeyRemoval()
    expect(onFailure).toHaveBeenCalledOnce()
  })
})
