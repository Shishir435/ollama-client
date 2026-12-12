import { beforeEach, describe, expect, it, vi } from "vitest"

const order = vi.hoisted(() => [] as string[])
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }
}))
vi.mock("@/lib/repositories/chat-history", () => ({
  deleteSessionRow: vi.fn(async () => void order.push("session")),
  deleteMessagesBySession: vi.fn(async () => void order.push("messages")),
  deleteFilesBySession: vi.fn(async () => void order.push("files"))
}))
vi.mock("@/lib/embeddings/vector-store", () => ({
  deleteVectors: vi.fn(async () => {
    order.push("vectors")
    return 0
  })
}))

import { deleteVectors } from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import { deleteSessionData } from "../session-delete"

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
