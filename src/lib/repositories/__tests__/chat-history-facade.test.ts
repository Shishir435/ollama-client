import { describe, expect, it, vi } from "vitest"

vi.mock("../sqlite-chat-history", () => ({
  getAllSessionsOrderedByRecency: vi.fn(async () => "sqlite:getAllSessions"),
  getAllSessions: vi.fn(),
  getSession: vi.fn(),
  getDisabledConnectorIds: vi.fn(),
  getContextOverrides: vi.fn(),
  setContextSwitch: vi.fn(),
  getLatestSession: vi.fn(),
  addSession: vi.fn(),
  bulkPutSessions: vi.fn(),
  updateSession: vi.fn(),
  deleteSessionRow: vi.fn(),
  getMessage: vi.fn(),
  getMessageAncestorPage: vi.fn(),
  getMessageForIndexing: vi.fn(),
  countMessages: vi.fn(),
  getAllMessages: vi.fn(),
  getMessagesPaginated: vi.fn(),
  getMessagesAfterId: vi.fn(),
  getMessagesBySessionOrderedByTimestamp: vi.fn(),
  getMessageTreeBySession: vi.fn(),
  getMessagesByIds: vi.fn(),
  getMessagesBySession: vi.fn(),
  getMessagesBySessionAtTimestamp: vi.fn(),
  getMessagesByParents: vi.fn(),
  getRootMessagesForSession: vi.fn(),
  addMessage: vi.fn(),
  appendMessage: vi.fn(),
  updateMessage: vi.fn(),
  updateMessageWithImages: vi.fn(),
  finalizeInterruptedMessages: vi.fn(),
  touchMessageActivity: vi.fn(),
  deleteMessagesBySession: vi.fn(),
  deleteMessageSubtree: vi.fn(),
  searchMessages: vi.fn(),
  appendRunTurn: vi.fn(),
  attachRunToMessage: vi.fn(),
  getAttachedFileIds: vi.fn(),
  setPagesStopped: vi.fn(),
  getFilesByMessageIds: vi.fn(),
  getFileMetadataByMessageIds: vi.fn(),
  getFileDataByRowIds: vi.fn(),
  bulkAddFiles: vi.fn(),
  deleteFilesBySession: vi.fn(),
  flushChatHistory: vi.fn(),
  dropDatabase: vi.fn()
}))

import * as sqliteRepo from "../sqlite-chat-history"

describe("chat-history facade", () => {
  it("routes chat history through SQLite", async () => {
    const facade = await import("../chat-history")

    const result = await facade.getAllSessionsOrderedByRecency()

    expect(result).toBe("sqlite:getAllSessions")
    expect(sqliteRepo.getAllSessionsOrderedByRecency).toHaveBeenCalledTimes(1)
  })
})
