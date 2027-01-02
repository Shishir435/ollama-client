import { beforeEach, describe, expect, it, vi } from "vitest"

const order = vi.hoisted(() => [] as string[])
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }
}))
vi.mock("@/lib/repositories/chat-history", () => ({
  deleteSessionRow: vi.fn(async () => void order.push("session")),
  deleteMessagesBySession: vi.fn(async () => void order.push("messages")),
  deleteFilesBySession: vi.fn(async () => void order.push("files")),
  deleteMessageSubtree: vi.fn()
}))
vi.mock("@/lib/repositories/turn-runs", () => ({
  getUnfinishedTurns: vi.fn(async () => [])
}))
vi.mock("@/lib/repositories/tool-loop-runs", () => ({
  deleteToolLoopRunsBySession: vi.fn(async () => undefined)
}))
vi.mock("@/background/turns/turn-recovery", () => ({
  stopDurableTurn: vi.fn(async (id: string) => void order.push(`stop ${id}`))
}))
vi.mock("@/lib/embeddings/vector-cleanup-receipts", () => ({
  sweepVectorCleanupReceipts: vi.fn(async () => 0)
}))
vi.mock("@/lib/embeddings/vector-store", () => ({
  deleteVectors: vi.fn(async () => {
    order.push("vectors")
    return 0
  })
}))

import { sweepVectorCleanupReceipts } from "@/lib/embeddings/vector-cleanup-receipts"
import { deleteVectors } from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import { deleteMessageSubtree } from "@/lib/repositories/chat-history"
import { deleteToolLoopRunsBySession } from "@/lib/repositories/tool-loop-runs"
import { getUnfinishedTurns } from "@/lib/repositories/turn-runs"
import { deleteMessageData, deleteSessionData } from "../session-delete"

const FULL_SEQUENCE = ["session", "messages", "files", "vectors"]

describe("deleteSessionData", () => {
  beforeEach(() => {
    order.length = 0
    vi.clearAllMocks()
  })

  it("deletes chat rows and then vectors", async () => {
    await expect(deleteSessionData({ sessionId: "s-1" })).resolves.toEqual({
      deleted: true
    })
    expect(order).toEqual(FULL_SEQUENCE)
    expect(deleteVectors).toHaveBeenCalledWith({
      sessionId: "s-1",
      type: "chat"
    })
  })

  it("stops the chat's answer first, or the model keeps writing it", async () => {
    vi.mocked(getUnfinishedTurns).mockResolvedValueOnce([{ id: "turn-1" }])
    await deleteSessionData({ sessionId: "s-1" })
    expect(order).toEqual(["stop turn-1", ...FULL_SEQUENCE])
    expect(deleteToolLoopRunsBySession).toHaveBeenCalledWith("s-1")
  })

  it("still deletes the chat when its answer cannot be stopped", async () => {
    vi.mocked(getUnfinishedTurns).mockRejectedValueOnce(new Error("busy"))
    await deleteSessionData({ sessionId: "s-1" })
    expect(order).toEqual(FULL_SEQUENCE)
  })

  /**
   * The chat's rows are already gone by then, so a vector failure is logged
   * rather than reported as a failed delete.
   */
  it("reports the chat deleted when only the vector delete fails", async () => {
    vi.mocked(deleteVectors).mockRejectedValueOnce(new Error("quota"))
    await expect(deleteSessionData({ sessionId: "s-1" })).resolves.toEqual({
      deleted: true
    })
    expect(order).toEqual(FULL_SEQUENCE.slice(0, -1))
    expect(logger.error).toHaveBeenCalledOnce()
  })
})

describe("deleteMessageData", () => {
  beforeEach(() => {
    order.length = 0
    vi.clearAllMocks()
  })

  it("stops only the answers it removed and does not wait for vectors", async () => {
    const deleted = { sessionId: "s-1", messageIds: [4, 5], repairedLeaf: true }
    vi.mocked(deleteMessageSubtree).mockResolvedValueOnce(deleted)
    vi.mocked(getUnfinishedTurns).mockResolvedValueOnce([
      { id: "gone", assistantMessageId: 5 },
      { id: "other-branch", assistantMessageId: 9 },
      { id: "not-started" }
    ])
    vi.mocked(sweepVectorCleanupReceipts).mockReturnValueOnce(
      new Promise(() => {})
    )

    await expect(deleteMessageData({ messageId: 4 })).resolves.toEqual({
      deleted
    })
    expect(order).toEqual(["stop gone"])
  })

  it("reports a message that was already gone", async () => {
    vi.mocked(deleteMessageSubtree).mockResolvedValueOnce(undefined)
    await expect(deleteMessageData({ messageId: 4 })).resolves.toEqual({
      deleted: null
    })
  })
})
