import type { TurnStatus } from "@ollama-client/contracts/turns"
import { safePostChatStreamEvent } from "@/background/lib/runtime-delivery"
import {
  attachDurableTurnObserver,
  cleanupTurnObservers,
  cleanupTurnRuntimeState,
  forwardTurn,
  getTurnRuntimeSnapshot,
  hasTurnObservers,
  isTerminalEvent,
  removeObserver,
  retainTurnRuntimeSnapshot,
  type TurnOutput
} from "@/background/turns/turn-observers"
import { isImageFile, storedFileToImage } from "@/lib/image-utils"
import { logger } from "@/lib/logger"
import {
  getFilesByMessageIds,
  getMessage
} from "@/lib/repositories/chat-history"
import { getTurnRun } from "@/lib/repositories/turn-runs"
import { CHAT_STREAM_EVENT_TYPES } from "@/protocol/streams"
import type { ChatMessage } from "@/types"

const isTerminalStatus = (status: TurnStatus): boolean =>
  status === "completed" || status === "failed" || status === "cancelled"

const readPersistedAssistant = async (
  assistantMessageId: number | undefined
): Promise<ChatMessage | null> => {
  if (assistantMessageId === undefined) return null
  const [assistant, files] = await Promise.all([
    getMessage(assistantMessageId),
    getFilesByMessageIds([assistantMessageId])
  ])
  if (!assistant) return null
  const images = files.filter(isImageFile).map(storedFileToImage)
  return images.length > 0 ? { ...assistant, images } : assistant
}

/**
 * Tell anyone still watching how the turn ended.
 *
 * The stream's own last event detaches its observers, so any left once a run is
 * over were told nothing: it failed before the model was asked, or a stop got
 * there first. Without this they would wait on a turn that no longer exists.
 */
export const settleTurnObservers = async (turnId: string): Promise<void> => {
  if (!hasTurnObservers(turnId)) return
  try {
    const turn = await getTurnRun(turnId)
    if (!turn || !isTerminalStatus(turn.status)) return
    const assistant = await readPersistedAssistant(turn.assistantMessageId)
    forwardTurn(turnId, {
      version: 1,
      type: CHAT_STREAM_EVENT_TYPES.SNAPSHOT,
      requestId: turnId,
      seq: -1,
      sequenceReset: true,
      status: turn.status,
      ...(assistant ? { assistant } : {}),
      ...(turn.failure ? { failure: turn.failure } : {})
    })
  } catch (error) {
    logger.warn("Could not report how a turn ended", "TurnReconnect", {
      turnId,
      error
    })
  }
}

/**
 * Hand a returning panel everything it missed, then resume live delivery.
 *
 * The snapshot is assembled from the producer's in-memory state when there is
 * one and the persisted assistant row otherwise, which is what makes a reconnect
 * after a worker restart differ from one after a panel close.
 */
export const reconnectDurableTurn = async (
  turnId: string,
  afterSeq: number,
  output: TurnOutput
): Promise<void> => {
  if (!output.port || output.isPortClosed?.()) return
  const releaseSnapshot = retainTurnRuntimeSnapshot(turnId)
  try {
    // Buffer first, but do not expose live chunks until the snapshot has been
    // sent. This closes the async persistence-read race without missing events.
    const observer = attachDurableTurnObserver(turnId, output, false)
    if (!observer) return
    const turn = await getTurnRun(turnId).catch((error) => {
      removeObserver(turnId, observer)
      throw error
    })
    if (!turn) {
      safePostChatStreamEvent(output.port, {
        version: 1,
        type: CHAT_STREAM_EVENT_TYPES.SNAPSHOT,
        requestId: turnId,
        seq: -1,
        sequenceReset: true,
        status: "failed",
        failure: {
          status: 404,
          message: "Durable turn not found",
          kind: "storage"
        }
      })
      cleanupTurnRuntimeState(turnId)
      return
    }

    const persistedAssistant = await readPersistedAssistant(
      turn.assistantMessageId
    ).catch((error) => {
      removeObserver(turnId, observer)
      throw error
    })
    if (!output.port || output.isPortClosed?.()) {
      removeObserver(turnId, observer)
      return
    }
    const runtimeSnapshot = getTurnRuntimeSnapshot(turnId)
    /**
     * Without a producer the turn is asked again from the start, so the text
     * of the interrupted attempt must not stay in front of the new one.
     */
    const writtenAgain =
      persistedAssistant &&
      !persistedAssistant.done &&
      !isTerminalStatus(turn.status) &&
      turn.status !== "cancelling"
    const assistant =
      runtimeSnapshot?.assistant ??
      (writtenAgain
        ? { ...persistedAssistant, content: "", thinking: undefined }
        : persistedAssistant)
    const seq = runtimeSnapshot?.seq ?? -1
    // A lower producer cursor means the worker restarted and began a fresh
    // sequence epoch. The snapshot remains authoritative for accumulated text.
    const sequenceReset = runtimeSnapshot === undefined || seq < afterSeq
    safePostChatStreamEvent(output.port, {
      version: 1,
      type: CHAT_STREAM_EVENT_TYPES.SNAPSHOT,
      requestId: turnId,
      seq,
      sequenceReset,
      status: turn.status,
      ...(assistant ? { assistant } : {}),
      ...(runtimeSnapshot
        ? { thinkingState: runtimeSnapshot.thinkingState }
        : {}),
      ...(turn.failure
        ? {
            failure: turn.failure
          }
        : {})
    })
    observer.ready = true
    const buffered = observer.pending.splice(0)
    for (const message of buffered) {
      if (
        message.type === CHAT_STREAM_EVENT_TYPES.CHUNK &&
        message.seq !== undefined &&
        message.seq <= seq
      ) {
        continue
      }
      safePostChatStreamEvent(output.port, message)
    }
    if (
      assistant?.done ||
      isTerminalStatus(turn.status) ||
      buffered.some(isTerminalEvent)
    ) {
      cleanupTurnObservers(turnId)
    }
  } finally {
    releaseSnapshot()
  }
}
