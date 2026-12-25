import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEmbeddingMigration } from "../use-embedding-migration"

const mocks = vi.hoisted(() => ({
  countMessages: vi.fn(),
  getMessagesPaginated: vi.fn(),
  // above(0).count() — how many vectors already have messageId
  vectorsWithIdCount: vi.fn(),
  // equals(id).first() — check if a specific message is already embedded
  vectorFirst: vi.fn(),
  requestMessageIndexing: vi.fn(),
  storeVector: vi.fn(),
  chunkTextAsync: vi.fn(),
  clearedIds: new Set<number>()
}))

vi.mock("@/lib/repositories/chat-history", () => ({
  countMessages: mocks.countMessages,
  getMessagesPaginated: mocks.getMessagesPaginated
}))

vi.mock("@/lib/embeddings/vector-store", () => ({
  vectorDb: {
    messageState: {
      filter: () => ({ count: async () => mocks.clearedIds.size })
    },
    vectors: {
      where: vi.fn(() => ({
        above: vi.fn(() => ({ count: mocks.vectorsWithIdCount })),
        equals: vi.fn(() => ({
          first: mocks.vectorFirst
        }))
      }))
    }
  },
  storeVector: mocks.storeVector
}))

vi.mock("@/lib/embeddings/message-revisions", () => ({
  withoutClearedMessages: async (ids: number[]) =>
    ids.filter((id) => !mocks.clearedIds.has(id))
}))

vi.mock("@/protocol/embedding-client", () => ({
  requestMessageIndexing: mocks.requestMessageIndexing
}))

vi.mock("@/lib/embeddings/chunker", () => ({
  chunkTextAsync: mocks.chunkTextAsync
}))

vi.mock("@/lib/embeddings/config", () => ({
  getEmbeddingConfig: vi.fn().mockResolvedValue({
    chunkSize: 512,
    chunkOverlap: 50,
    chunkingStrategy: "recursive"
  })
}))

// Advance fake timers + drain microtask queue
const flush = async (ticks = 30) => {
  for (let i = 0; i < ticks; i++) {
    vi.advanceTimersByTime(100)
    await Promise.resolve()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.clearedIds.clear()
  mocks.storeVector.mockResolvedValue(undefined)
  mocks.chunkTextAsync.mockResolvedValue([{ text: "chunk text" }])
  mocks.requestMessageIndexing.mockResolvedValue({ embedding: [0.1, 0.2, 0.3] })
  mocks.vectorFirst.mockResolvedValue(null)
  mocks.vectorsWithIdCount.mockResolvedValue(0)
})

afterEach(() => {
  vi.useRealTimers()
})

describe("useEmbeddingMigration", () => {
  it("starts with isMigrating=false, progress=0, total=0", () => {
    mocks.countMessages.mockResolvedValue(0)
    const { result } = renderHook(() => useEmbeddingMigration())
    expect(result.current.isMigrating).toBe(false)
    expect(result.current.progress).toBe(0)
    expect(result.current.total).toBe(0)
  })

  it("does not start migration when there are zero messages", async () => {
    mocks.countMessages.mockResolvedValue(0)
    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await Promise.resolve()
    })

    expect(mocks.getMessagesPaginated).not.toHaveBeenCalled()
  })

  it("delays migration start by 5 seconds", async () => {
    mocks.countMessages.mockResolvedValue(5)

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(4999)
      await Promise.resolve()
    })

    expect(mocks.countMessages).not.toHaveBeenCalled()
  })

  it("cancels the startup timer on unmount", async () => {
    mocks.countMessages.mockResolvedValue(5)

    const { unmount } = renderHook(() => useEmbeddingMigration())
    unmount()

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await Promise.resolve()
    })

    expect(mocks.countMessages).not.toHaveBeenCalled()
  })

  it("skips migration when vector coverage is already >= 90%", async () => {
    mocks.countMessages.mockResolvedValue(10)
    mocks.vectorsWithIdCount.mockResolvedValue(10)

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(5)
    })

    expect(mocks.getMessagesPaginated).not.toHaveBeenCalled()
  })

  it("leaves a fully cleared memory alone", async () => {
    mocks.countMessages.mockResolvedValue(2)
    mocks.clearedIds.add(1).add(2)

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(20)
    })

    expect(mocks.getMessagesPaginated).not.toHaveBeenCalled()
  })

  it("indexes new messages without bringing back cleared ones", async () => {
    mocks.countMessages.mockResolvedValue(2)
    mocks.clearedIds.add(1)
    mocks.getMessagesPaginated
      .mockResolvedValueOnce([
        { id: 1, role: "user", content: "Cleared", sessionId: "s1" },
        { id: 2, role: "user", content: "Sent afterwards", sessionId: "s1" }
      ])
      .mockResolvedValue([])

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(30)
    })

    expect(mocks.requestMessageIndexing).toHaveBeenCalledExactlyOnceWith([2], {
      removeLegacyVectors: true
    })
  })

  it("skips system messages during migration", async () => {
    mocks.countMessages.mockResolvedValue(1)
    mocks.getMessagesPaginated
      .mockResolvedValueOnce([
        { id: 1, role: "system", content: "Be helpful.", sessionId: "s1" }
      ])
      .mockResolvedValue([])

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(20)
    })

    expect(mocks.requestMessageIndexing).not.toHaveBeenCalled()
  })

  it("skips incomplete assistant messages (done !== true)", async () => {
    mocks.countMessages.mockResolvedValue(1)
    mocks.getMessagesPaginated
      .mockResolvedValueOnce([
        {
          id: 1,
          role: "assistant",
          content: "Partial...",
          sessionId: "s1",
          done: false
        }
      ])
      .mockResolvedValue([])

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(20)
    })

    expect(mocks.requestMessageIndexing).not.toHaveBeenCalled()
  })

  it("skips messages that already have a vector with messageId", async () => {
    mocks.countMessages.mockResolvedValue(1)
    mocks.vectorFirst.mockResolvedValue({ id: 99, content: "already embedded" })
    mocks.getMessagesPaginated
      .mockResolvedValueOnce([
        { id: 42, role: "user", content: "Already embedded?", sessionId: "s1" }
      ])
      .mockResolvedValue([])

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(20)
    })

    expect(mocks.requestMessageIndexing).not.toHaveBeenCalled()
  })

  it("queues canonical ids for background migration without writing vectors in the panel", async () => {
    mocks.countMessages.mockResolvedValue(1)
    mocks.getMessagesPaginated
      .mockResolvedValueOnce([
        { id: 1, role: "user", content: "What is TypeScript?", sessionId: "s1" }
      ])
      .mockResolvedValue([])

    renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(30)
    })

    expect(mocks.requestMessageIndexing).toHaveBeenCalledOnce()
    expect(mocks.requestMessageIndexing).toHaveBeenCalledWith([1], {
      removeLegacyVectors: true
    })
    expect(mocks.storeVector).not.toHaveBeenCalled()
  })

  it("settles without writing vectors when the background queue rejects the request", async () => {
    mocks.countMessages.mockResolvedValue(1)
    mocks.getMessagesPaginated
      .mockResolvedValueOnce([
        { id: 1, role: "user", content: "Embed this please", sessionId: "s1" }
      ])
      .mockResolvedValue([])
    mocks.requestMessageIndexing.mockRejectedValue(
      new Error("Queue unavailable")
    )

    const { result } = renderHook(() => useEmbeddingMigration())

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await flush(30)
    })

    // Should complete migration without throwing
    expect(result.current.isMigrating).toBe(false)
  })
})
