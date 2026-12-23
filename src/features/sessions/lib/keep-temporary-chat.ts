import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { splitStoredFiles } from "@/features/sessions/lib/message-tree"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { allowLeaving } from "@/features/sessions/stores/temporary-chat"
import { assignChat } from "@/features/workspaces/store"
import { logger } from "@/lib/logger"
import * as repo from "@/lib/repositories/chat-history"
import { copyTurnReceipts } from "@/lib/repositories/turn-runs"
import {
  savedChatId,
  temporaryChatWorkspace,
  withoutTemporaryIds
} from "@/lib/temporary-chat"
import type { ChatMessage, ChatSession } from "@/types"

/**
 * The chat as an ordinary one: a new id, and messages numbered from 1. The
 * temporary ids must all go, since any row that still names one stays in memory.
 */
const asSavedChat = async (
  chatId: string,
  id: string
): Promise<{ chat: ChatSession; order: number[] }> => {
  const session = await repo.getSession(chatId)
  if (!session) throw new Error("The temporary chat is no longer open")
  const stored = await repo.getMessagesBySessionOrderedByTimestamp(chatId)
  stored.sort((a, b) => Number(a.id) - Number(b.id))
  const order = stored.map((message) => Number(message.id))
  const position = new Map(order.map((rowId, index) => [rowId, index + 1]))
  const files = await repo.getFilesByMessageIds(order)

  const messages = stored.map((message): ChatMessage => {
    const { attachments, images } = splitStoredFiles(
      files.filter((file) => file.messageId === message.id)
    )
    return {
      ...message,
      id: position.get(Number(message.id)),
      parentId: position.get(Number(message.parentId)),
      metrics: withoutTemporaryIds(message.metrics, chatId, id),
      attachments,
      images
    }
  })
  /** Left meanwhile, the chat may have ended while it was read. */
  if (!(await repo.getSession(chatId)))
    throw new Error("The temporary chat ended before it was saved")
  return {
    chat: {
      ...session,
      id,
      currentLeafId: position.get(Number(session.currentLeafId)),
      messages
    },
    order
  }
}

/**
 * Save an open temporary chat as an ordinary one and open that instead.
 *
 * The memory copy is let go only after the saved one is complete, so a failure
 * leaves the temporary chat exactly as it was. Resolves to the saved messages.
 */
export const keepTemporaryChat = async (
  chatId: string
): Promise<{ id: string; messages: ChatMessage[] }> => {
  const id = savedChatId(chatId)
  const { chat, order } = await asSavedChat(chatId, id)
  const workspace = temporaryChatWorkspace(chatId)
  /** Bound before it is saved, so its workspace's limits apply from the start. */
  if (workspace) await assignChat(id, workspace)
  try {
    await repo.bulkPutSessions([chat])
  } catch (error) {
    if (workspace) await assignChat(id, "")
    throw error
  }

  const saved = await repo.getMessagesBySessionOrderedByTimestamp(id)
  /** Written in the order given, so the row ids rise the same way. */
  const savedIds = saved.map((message) => Number(message.id))
  savedIds.sort((a, b) => a - b)
  await copyTurnReceipts(
    chatId,
    id,
    new Map(order.map((rowId, index) => [rowId, savedIds[index]]))
  ).catch((error: unknown) =>
    logger.warn("Kept a chat without its turn receipts", "TemporaryChat", {
      error
    })
  )

  chatSessionStore.setState((state) => ({
    sessions: [
      { ...chat, currentLeafId: undefined, messages: [] },
      ...state.sessions
    ]
  }))
  /** Someone who moved on meanwhile stays where they are, with their own draft. */
  if (chatSessionStore.getState().currentSessionId !== chatId)
    return { id, messages: saved }
  const { input, stagedSummaryPage, omittedImages } = chatInputStore.getState()
  allowLeaving(chatId)
  void chatSessionStore.getState().setCurrentSessionId(id)
  /** What was being written moves along, before the panel draws the new chat. */
  chatInputStore.setState({
    input,
    stagedSummaryPage,
    omittedImages,
    draftAdoptedBy: id
  })
  return { id, messages: saved }
}
