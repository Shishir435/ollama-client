import { describe, expect, it, vi } from "vitest"
import type { ChatMessage } from "@/types"
import { rebuildEmbeddings } from "../embedding-rebuild"

const noFiles = {
  countFilePassages: async () => new Map<string, number>(),
  reembedFile: vi.fn()
}

describe("rebuildEmbeddings", () => {
  it("clears cache and vectors without embedding messages when memory is disabled", async () => {
    const clearEmbeddingCache = vi.fn()
    const clearVectors = vi.fn().mockResolvedValue(3)
    const getEmbeddableMessagesBySession = vi.fn()
    const embedMessages = vi.fn()
    const onProgress = vi.fn()
    const onVectorsCleared = vi.fn()

    const result = await rebuildEmbeddings({
      ...noFiles,
      memoryEnabled: false,
      clearEmbeddingCache,
      clearVectors,
      getEmbeddableMessagesBySession,
      embedMessages,
      onProgress,
      onVectorsCleared
    })

    expect(clearEmbeddingCache).toHaveBeenCalledTimes(1)
    expect(clearVectors).toHaveBeenCalledTimes(1)
    expect(onVectorsCleared).toHaveBeenCalledTimes(1)
    expect(getEmbeddableMessagesBySession).not.toHaveBeenCalled()
    expect(embedMessages).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenCalledWith({ current: 0, total: 0 })
    expect(result).toEqual({ current: 0, total: 0, failedFiles: 0 })
  })

  it("embeds chat messages by session and reports progress", async () => {
    const clearEmbeddingCache = vi.fn()
    const clearVectors = vi.fn().mockResolvedValue(0)
    const embedMessages = vi.fn().mockResolvedValue(undefined)
    const onProgress = vi.fn()
    const onVectorsCleared = vi.fn()
    const sessionA: ChatMessage[] = [
      { role: "user" as const, content: "first message" }
    ]
    const sessionB: ChatMessage[] = [
      { role: "assistant" as const, content: "second message", done: true },
      { role: "user" as const, content: "third message" }
    ]

    const result = await rebuildEmbeddings({
      ...noFiles,
      memoryEnabled: true,
      clearEmbeddingCache,
      clearVectors,
      getEmbeddableMessagesBySession: vi.fn().mockResolvedValue({
        messagesBySession: new Map([
          ["a", sessionA],
          ["empty", []],
          ["b", sessionB]
        ]),
        totalMessages: 3
      }),
      embedMessages,
      onProgress,
      onVectorsCleared,
      pauseMs: 0
    })

    expect(embedMessages).toHaveBeenNthCalledWith(1, sessionA, "a")
    expect(embedMessages).toHaveBeenNthCalledWith(2, sessionB, "b")
    expect(onProgress).toHaveBeenNthCalledWith(1, { current: 0, total: 3 })
    expect(onProgress).toHaveBeenNthCalledWith(2, { current: 1, total: 3 })
    expect(onProgress).toHaveBeenNthCalledWith(3, { current: 3, total: 3 })
    expect(onVectorsCleared).toHaveBeenCalledTimes(1)
    expect(clearVectors.mock.invocationCallOrder[0]).toBeLessThan(
      onVectorsCleared.mock.invocationCallOrder[0]
    )
    expect(onVectorsCleared.mock.invocationCallOrder[0]).toBeLessThan(
      embedMessages.mock.invocationCallOrder[0]
    )
    expect(result).toEqual({ current: 3, total: 3, failedFiles: 0 })
  })

  it("stops before clearing vectors when cache clearing throws", async () => {
    const clearEmbeddingCache = vi.fn(() => {
      throw new Error("cache failed")
    })
    const clearVectors = vi.fn()

    await expect(
      rebuildEmbeddings({
        ...noFiles,
        memoryEnabled: true,
        clearEmbeddingCache,
        clearVectors,
        getEmbeddableMessagesBySession: vi.fn(),
        embedMessages: vi.fn()
      })
    ).rejects.toThrow("cache failed")

    expect(clearVectors).not.toHaveBeenCalled()
  })

  it("stops before clearing existing vectors when message discovery fails", async () => {
    const clearVectors = vi.fn()

    await expect(
      rebuildEmbeddings({
        ...noFiles,
        memoryEnabled: true,
        clearEmbeddingCache: vi.fn(),
        clearVectors,
        getEmbeddableMessagesBySession: vi
          .fn()
          .mockRejectedValue(new Error("source read failed")),
        embedMessages: vi.fn()
      })
    ).rejects.toThrow("source read failed")

    expect(clearVectors).not.toHaveBeenCalled()
  })

  it("stops before clearing vectors when the files cannot be listed", async () => {
    const clearVectors = vi.fn()

    await expect(
      rebuildEmbeddings({
        ...noFiles,
        memoryEnabled: false,
        clearEmbeddingCache: vi.fn(),
        clearVectors,
        getEmbeddableMessagesBySession: vi.fn(),
        embedMessages: vi.fn(),
        countFilePassages: vi.fn().mockRejectedValue(new Error("read failed"))
      })
    ).rejects.toThrow("read failed")

    expect(clearVectors).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    "re-embeds every uploaded file with memory set to %s, past one that fails",
    async (memoryEnabled) => {
      const reembedFile = vi.fn(
        async (fileId: string, onProgress: (done: number) => void) => {
          if (fileId === "broken") throw new Error("offline")
          onProgress(1)
        }
      )
      const onFileError = vi.fn()
      const progress: number[] = []

      const result = await rebuildEmbeddings({
        memoryEnabled,
        clearEmbeddingCache: vi.fn(),
        clearVectors: vi.fn(),
        getEmbeddableMessagesBySession: vi.fn().mockResolvedValue({
          messagesBySession: new Map(),
          totalMessages: 0
        }),
        embedMessages: vi.fn(),
        countFilePassages: async () =>
          new Map([
            ["broken", 3],
            ["notes", 2]
          ]),
        reembedFile,
        onFileError,
        onProgress: ({ current, total }) => {
          expect(total).toBe(5)
          progress.push(current)
        }
      })

      expect(reembedFile.mock.calls.map(([id]) => id)).toEqual([
        "broken",
        "notes"
      ])
      expect(onFileError).toHaveBeenCalledExactlyOnceWith(
        "broken",
        expect.any(Error)
      )
      expect(progress).toEqual([0, 3, 4, 5])
      expect(result).toEqual({ current: 5, total: 5, failedFiles: 1 })
    }
  )
})
