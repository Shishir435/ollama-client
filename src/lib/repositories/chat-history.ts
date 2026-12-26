import * as sqliteRepo from "./sqlite-chat-history"

export type { MessageSearchHit } from "./message-search"
export type { MessageTreeRow } from "./sqlite-chat-history"

/**
 * SQLite-only chat-history facade.
 *
 * Dexie chat-history fallback has been retired. Vector and knowledge
 * databases still use Dexie separately; chat sessions/messages/files
 * route only through SQLite now.
 */

export const getAllSessionsOrderedByRecency =
  sqliteRepo.getAllSessionsOrderedByRecency
export const getAllSessions = sqliteRepo.getAllSessions
export const getSession = sqliteRepo.getSession
export const getDisabledConnectorIds = sqliteRepo.getDisabledConnectorIds
export const getContextOverrides = sqliteRepo.getContextOverrides
export const setContextSwitch = sqliteRepo.setContextSwitch
export const setPagesStopped = sqliteRepo.setPagesStopped
export const getLatestSession = sqliteRepo.getLatestSession
export const addSession = sqliteRepo.addSession
export const bulkPutSessions = sqliteRepo.bulkPutSessions
export const updateSession = sqliteRepo.updateSession
export const deleteSessionRow = sqliteRepo.deleteSessionRow

export const getMessageAncestorPage = sqliteRepo.getMessageAncestorPage
export const getMessage = sqliteRepo.getMessage
export const getMessageForIndexing = sqliteRepo.getMessageForIndexing
export const countMessages = sqliteRepo.countMessages
export const searchMessages = sqliteRepo.searchMessages
export const getAllMessages = sqliteRepo.getAllMessages
export const getMessagesPaginated = sqliteRepo.getMessagesPaginated
export const getMessagesAfterId = sqliteRepo.getMessagesAfterId
export const getMessagesBySessionOrderedByTimestamp =
  sqliteRepo.getMessagesBySessionOrderedByTimestamp
export const getMessageTreeBySession = sqliteRepo.getMessageTreeBySession
export const getMessagesByIds = sqliteRepo.getMessagesByIds
export const getMessagesBySession = sqliteRepo.getMessagesBySession
export const getMessagesBySessionAtTimestamp =
  sqliteRepo.getMessagesBySessionAtTimestamp
export const getMessagesByParents = sqliteRepo.getMessagesByParents
export const getRootMessagesForSession = sqliteRepo.getRootMessagesForSession
export const addMessage = sqliteRepo.addMessage
export const appendMessage = sqliteRepo.appendMessage
export const updateMessage = sqliteRepo.updateMessage
export const updateMessageWithImages = sqliteRepo.updateMessageWithImages
export const finalizeInterruptedMessages =
  sqliteRepo.finalizeInterruptedMessages
export const touchMessageActivity = sqliteRepo.touchMessageActivity
export const deleteMessagesBySession = sqliteRepo.deleteMessagesBySession
export const deleteMessageSubtree = sqliteRepo.deleteMessageSubtree

export const getFilesByMessageIds = sqliteRepo.getFilesByMessageIds
export const getFileMetadataByMessageIds =
  sqliteRepo.getFileMetadataByMessageIds
export const getAttachedFileIds = sqliteRepo.getAttachedFileIds
export const getFileDataByRowIds = sqliteRepo.getFileDataByRowIds
export const bulkAddFiles = sqliteRepo.bulkAddFiles
export const deleteFilesBySession = sqliteRepo.deleteFilesBySession

export const flushChatHistory = sqliteRepo.flushChatHistory
export const dropDatabase = sqliteRepo.dropDatabase
