import type {
  SessionsDeleteMessageRequest,
  SessionsDeleteMessageResult,
  SessionsDeleteRequest,
  SessionsDeleteResult
} from "@ollama-client/contracts/session-rpc"
import { forgetSentContext } from "@/background/lib/sent-context"
import { forgetTabNotes } from "@/background/lib/turn-tab-notes"
import { stopDurableTurn } from "@/background/turns/turn-recovery"
import { sweepVectorCleanupReceipts } from "@/lib/embeddings/vector-cleanup-receipts"
import { deleteVectors } from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import * as repo from "@/lib/repositories/chat-history"
import { deleteToolLoopRunsBySession } from "@/lib/repositories/tool-loop-runs"
import { getUnfinishedTurns } from "@/lib/repositories/turn-runs"
import { keepWorkerAwake } from "@/lib/worker-heartbeat"

/**
 * Stop answers still being written in the chat. Nothing else would: the model
 * kept working, and its tools kept running, for a chat nobody can open.
 */
const stopAnswers = async (
  sessionId: string,
  belongs: (assistantMessageId?: number) => boolean = () => true
): Promise<void> => {
  try {
    for (const turn of await getUnfinishedTurns(sessionId))
      if (belongs(turn.assistantMessageId)) await stopDurableTurn(turn.id)
  } catch (error) {
    logger.error("Failed to stop a deleted answer", "sessionDelete", { error })
  }
}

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
  await stopAnswers(sessionId)
  await deleteToolLoopRunsBySession(sessionId)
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

/**
 * Delete a message and the replies below it. The reply does not wait for their
 * vectors: each has a receipt committed with the delete, and a start finishes
 * whatever this sweep does not.
 */
export const deleteMessageData = async ({
  messageId
}: SessionsDeleteMessageRequest): Promise<SessionsDeleteMessageResult> => {
  const deleted = await repo.deleteMessageSubtree(messageId)
  if (!deleted) return { deleted: null }
  const gone = new Set(deleted.messageIds)
  await stopAnswers(deleted.sessionId, (id) => id !== undefined && gone.has(id))
  const allowSleep = keepWorkerAwake()
  void sweepVectorCleanupReceipts()
    .catch((error) =>
      logger.error("Failed to sweep message embeddings", "sessionDelete", {
        error
      })
    )
    .finally(allowSleep)
  return { deleted }
}
