import { beforeEach, describe, expect, it, vi } from "vitest"
import { deleteVectors, storeVector } from "@/lib/embeddings/storage"
import { getMessageForIndexing } from "@/lib/repositories/chat-history"
import {
  acknowledgeMessageIndexJob,
  listAgentResultMessageIds,
  listMessageIndexJobs,
  queueMessageIndexJobs
} from "@/lib/repositories/message-index-jobs"
import { readSetting } from "@/lib/storage/setting-access"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { EmbeddingService } from "../embedding-service"
import {
  enqueueMessageIndexing,
  resumeMessageIndexing
} from "../message-indexer"

const CLEARED_ID = vi.hoisted(() => 41)

vi.mock("../embedding-service", () => ({
  EmbeddingService: { generate: vi.fn() }
}))
vi.mock("@/lib/embeddings/chunker", () => ({
  chunkTextAsync: vi.fn(async () => [
    { text: "first chunk" },
    { text: "TAIL-CANARY" }
  ])
}))
vi.mock("@/lib/embeddings/config", () => ({
  getEmbeddingConfig: vi.fn(async () => ({}))
}))
vi.mock("@/lib/embeddings/content-quality-filter", () => ({
  assessContentQuality: vi.fn(() => ({
    shouldEmbed: true,
    score: 1,
    reasons: []
  }))
}))
vi.mock("@/lib/embeddings/message-revisions", () => ({
  messageRevision: vi.fn(async () => "revision"),
  activateMessageRevision: vi.fn(async () => true),
  withoutClearedMessages: vi.fn(async (ids: number[]) =>
    ids.filter((id) => id !== CLEARED_ID)
  )
}))
vi.mock("@/lib/embeddings/storage", () => ({
  deleteVectors: vi.fn(async () => 0),
  storeVector: vi.fn(async () => 1)
}))
vi.mock("@/lib/repositories/chat-history", () => ({
  getMessageForIndexing: vi.fn()
}))
vi.mock("@/lib/repositories/message-index-jobs", () => ({
  listMessageIndexJobs: vi.fn(),
  acknowledgeMessageIndexJob: vi.fn(),
  listAgentResultMessageIds: vi.fn(async () => []),
  queueMessageIndexJobs: vi.fn()
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: vi.fn(async () => true)
}))
vi.mock("@/lib/workspaces/catalog", () => ({
  workspaceFor: vi.fn(async () => undefined)
}))

const job = { messageId: 7, token: "job-token" }
const embedding = { embedding: [1, 0], model: "local", providerId: "ollama" }
describe("background message indexing recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readSetting).mockResolvedValue(true as never)
    vi.mocked(getMessageForIndexing).mockResolvedValue({
      revision: "revision",
      token: "index-token",
      message: {
        id: 7,
        sessionId: "chat",
        role: "user",
        content: "A long message with a tail",
        timestamp: 1,
        done: true
      }
    })
    vi.mocked(listMessageIndexJobs).mockResolvedValue([])
    vi.mocked(EmbeddingService.generate).mockResolvedValue(embedding)
    vi.mocked(workspaceFor).mockResolvedValue(undefined)
  })

  it("stops sending a chat's chunks once it moves into a workspace", async () => {
    vi.mocked(listMessageIndexJobs).mockResolvedValueOnce([job])
    vi.mocked(workspaceFor)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ id: "work", localOnly: true } as never)

    await resumeMessageIndexing()

    expect(
      vi.mocked(EmbeddingService.generate).mock.calls.map(([text]) => text)
    ).toEqual(["first chunk"])
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(job)
  })
  it("removes saved agent results from memory once per worker", async () => {
    vi.resetModules()
    vi.mocked(listAgentResultMessageIds).mockResolvedValue([3, 9])
    const fresh = await import("../message-indexer")
    await fresh.resumeMessageIndexing()
    await fresh.resumeMessageIndexing()
    expect(deleteVectors).toHaveBeenCalledTimes(2)
    expect(deleteVectors).toHaveBeenCalledWith({ type: "chat", messageId: 3 })
    expect(deleteVectors).toHaveBeenCalledWith({ type: "chat", messageId: 9 })
    vi.mocked(listAgentResultMessageIds).mockResolvedValue([])
  })

  it("keeps indexing when the agent result purge fails, then retries it", async () => {
    vi.resetModules()
    vi.mocked(listAgentResultMessageIds)
      .mockRejectedValueOnce(new Error("db busy"))
      .mockResolvedValue([5])
    vi.mocked(deleteVectors).mockClear()
    vi.mocked(listMessageIndexJobs).mockResolvedValueOnce([job])
    const fresh = await import("../message-indexer")
    await expect(fresh.resumeMessageIndexing()).resolves.toBeUndefined()
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(job)
    await fresh.resumeMessageIndexing()
    expect(deleteVectors).toHaveBeenCalledWith({ type: "chat", messageId: 5 })
    vi.mocked(listAgentResultMessageIds).mockResolvedValue([])
  })

  it("leaves a failed tail job pending and retries every chunk with the same identity", async () => {
    vi.mocked(listMessageIndexJobs).mockResolvedValueOnce([job])
    vi.mocked(EmbeddingService.generate)
      .mockResolvedValueOnce(embedding)
      .mockResolvedValueOnce({ error: "offline" })
    await expect(resumeMessageIndexing()).rejects.toThrow(/retried/)
    expect(acknowledgeMessageIndexJob).not.toHaveBeenCalled()
    vi.mocked(listMessageIndexJobs).mockResolvedValueOnce([job])
    await resumeMessageIndexing()
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(job)
    const writes = vi.mocked(storeVector).mock.calls
    expect(writes.map(([content]) => content)).toEqual([
      "first chunk",
      "first chunk",
      "TAIL-CANARY"
    ])
    expect(writes[0][2]).toEqual(writes[1][2])
    expect(writes[2][2]).toMatchObject({
      messageId: 7,
      messageRevision: "revision",
      chunkIndex: 1,
      totalChunks: 2
    })
  })
  it("continues past a rejected job and later batches without acknowledging the failed job", async () => {
    const newer = { messageId: 50, token: "newer" }
    const last = { messageId: 100, token: "last" }
    vi.mocked(listMessageIndexJobs)
      .mockResolvedValueOnce([job, newer])
      .mockResolvedValueOnce([last])
    vi.mocked(EmbeddingService.generate).mockResolvedValueOnce({
      error: "one chunk rejected"
    })
    await expect(resumeMessageIndexing()).rejects.toThrow(/retried/)
    expect(acknowledgeMessageIndexJob).not.toHaveBeenCalledWith(job)
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(newer)
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(last)
    expect(listMessageIndexJobs).toHaveBeenCalledWith(50)
    expect(listMessageIndexJobs).toHaveBeenCalledWith(100)
  })
  it("does no indexing when memory is disabled", async () => {
    vi.mocked(readSetting).mockResolvedValue(false as never)
    await resumeMessageIndexing()
    expect(listMessageIndexJobs).not.toHaveBeenCalled()
    expect(EmbeddingService.generate).not.toHaveBeenCalled()
  })
  it("finishes supervised cancellation before restarting an independent rebuild", async () => {
    const controller = new AbortController()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.mocked(listMessageIndexJobs)
      .mockResolvedValueOnce([job])
      .mockResolvedValueOnce([job])
    vi.mocked(EmbeddingService.generate).mockImplementationOnce(async () => {
      await held
      return embedding
    })
    const supervised = resumeMessageIndexing(controller.signal)
    await vi.waitFor(() =>
      expect(EmbeddingService.generate).toHaveBeenCalledTimes(1)
    )
    const independent = resumeMessageIndexing()
    controller.abort()
    release()
    await expect(supervised).rejects.toMatchObject({ name: "AbortError" })
    await independent
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(job)
    expect(storeVector).toHaveBeenCalledTimes(2)
  })
  it("cancels a startup waiter without aborting independently owned work", async () => {
    const controller = new AbortController()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.mocked(listMessageIndexJobs).mockResolvedValueOnce([job])
    vi.mocked(EmbeddingService.generate).mockImplementationOnce(async () => {
      await held
      return embedding
    })
    const independent = resumeMessageIndexing()
    await vi.waitFor(() =>
      expect(EmbeddingService.generate).toHaveBeenCalledTimes(1)
    )
    const supervised = resumeMessageIndexing(controller.signal)
    controller.abort()
    await expect(supervised).rejects.toMatchObject({ name: "AbortError" })
    expect(acknowledgeMessageIndexJob).not.toHaveBeenCalled()
    release()
    await independent
    expect(acknowledgeMessageIndexJob).toHaveBeenCalledWith(job)
  })
  it("keeps the durable job when indexing is aborted during embedding", async () => {
    const controller = new AbortController()
    vi.mocked(listMessageIndexJobs).mockResolvedValueOnce([job])
    vi.mocked(EmbeddingService.generate).mockImplementationOnce(async () => {
      controller.abort()
      return embedding
    })
    await expect(
      resumeMessageIndexing(controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(storeVector).not.toHaveBeenCalled()
    expect(acknowledgeMessageIndexJob).not.toHaveBeenCalled()
  })
  it("does not index a message whose memory the user cleared", async () => {
    await enqueueMessageIndexing([CLEARED_ID, 42])
    expect(queueMessageIndexJobs).toHaveBeenCalledExactlyOnceWith([42], false)

    vi.mocked(queueMessageIndexJobs).mockClear()
    await enqueueMessageIndexing([CLEARED_ID])
    expect(queueMessageIndexJobs).not.toHaveBeenCalled()
  })
  it("still indexes everything when the user asks for a rebuild", async () => {
    await enqueueMessageIndexing([], { rebuild: true })
    expect(queueMessageIndexJobs).toHaveBeenCalledExactlyOnceWith([], true)
  })
})
