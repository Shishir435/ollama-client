import type {
  SessionsDeleteRequest,
  SessionsDeleteResult
} from "@ollama-client/contracts/session-rpc"
import { forgetSentContext } from "@/background/lib/sent-context"
import { forgetTabNotes } from "@/background/lib/turn-tab-notes"
import { deleteVectors } from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import * as repo from "@/lib/repositories/chat-history"

/**
 * Delete a conversation and everything it owns, in the background.
 *
 * The side panel used to run these steps itself, one request at a time, and
 * a panel closed during the Undo window starts them from `pagehide`: the page
 * was gone before the later requests were sent, and the chat came back on the
 * next open. One request carries the whole delete instead, and it runs to the
 * end here whether or not its sender is still alive.
 *
 * The signal is deliberately not threaded through: a delete stopped halfway
 * leaves a chat with no messages, which is worse than either outcome.
 */
export const deleteSessionData = async ({
  sessionId
}: SessionsDeleteRequest): Promise<SessionsDeleteResult> => {
  await repo.deleteSessionRow(sessionId)
  await repo.deleteMessagesBySession(sessionId)
  await repo.deleteFilesBySession(sessionId)
  await forgetTabNotes(sessionId)
  await forgetSentContext(sessionId)
  try {
    await deleteVectors({ sessionId, type: "chat" })
  } catch (error) {
    logger.error("Failed to delete session embeddings", "sessionDelete", {
      error
    })
  }
  return { deleted: true }
}
