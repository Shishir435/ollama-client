import type { TurnToast } from "@ollama-client/contracts/turns"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { clearAbortController } from "@/background/lib/abort-controller-registry"
import {
  claimTurnExecution,
  rowGeneration,
  turnsAllowed
} from "@/background/turns/turn-execution"
import { persistTurnFailure } from "@/background/turns/turn-generation"
import {
  attachDurableTurnObserver,
  cleanupTurnRuntimeState,
  forwardTurn,
  removeObserver,
  type TurnOutput
} from "@/background/turns/turn-observers"
import { settleTurnObservers } from "@/background/turns/turn-reconnect"
import {
  createTurnService,
  prepareTurnContext
} from "@/background/turns/turn-service-factory"
import { CHAT_STREAM_EVENT_TYPES } from "@/protocol/streams"
import type { ActivityEvent } from "@/types"

export { attachDurableTurnObserver } from "@/background/turns/turn-observers"
export { reconnectDurableTurn } from "@/background/turns/turn-reconnect"
export {
  requestDurableTurnStop,
  resumeIncompleteTurnRuns,
  stopDurableTurn
} from "@/background/turns/turn-recovery"

/**
 * Attach the callbacks a live submission has and a resumed one cannot.
 *
 * Context progress and warnings are delivered to whoever is watching now, so
 * they are wired here rather than persisted with the turn: a turn resumed after
 * a restart has no panel to narrate to, and rebuilding these from the stored
 * request would post events into nothing.
 */
const withLiveCallbacks = (submission: TurnSubmission) => {
  const context = submission.request.context
  return {
    ...context,
    onActivityEvent: (events: ActivityEvent[]) =>
      forwardTurn(submission.id, {
        version: 1,
        type: CHAT_STREAM_EVENT_TYPES.CONTEXT_PROGRESS,
        requestId: submission.id,
        events
      }),
    toast: (warning: TurnToast) =>
      forwardTurn(submission.id, {
        version: 1,
        type: CHAT_STREAM_EVENT_TYPES.CONTEXT_WARNING,
        requestId: submission.id,
        payload: warning
      })
  }
}

export const startDurableTurn = async (
  submission: TurnSubmission,
  userMessageId: number,
  assistantMessageId: number,
  output: TurnOutput
): Promise<void> => {
  const observer = attachDurableTurnObserver(submission.id, output)
  const rows = rowGeneration()
  const held = turnsAllowed()
  if (held) await held
  if (rows !== rowGeneration()) {
    /** Its question went with the replaced chats, so it ends as stopped. */
    if (observer) removeObserver(submission.id, observer)
    throw new DOMException("The chats were replaced", "AbortError")
  }
  const release = claimTurnExecution(submission.id)
  if (!release) return
  const contextOptions = withLiveCallbacks(submission)
  try {
    await createTurnService().start({
      id: submission.id,
      sessionId: submission.sessionId,
      mode: submission.mode,
      model: submission.model,
      providerId: submission.providerId,
      contextOptions,
      userMessage: submission.request.userMessage,
      userMessageId,
      assistantMessageId,
      prepareContextOptions: (options) =>
        prepareTurnContext(submission, options),
      createdAt: submission.createdAt
    })
    await settleTurnObservers(submission.id)
  } catch (error) {
    await persistTurnFailure(assistantMessageId, submission.model, error)
    /** The panel that asked is told by its handler, with the full error. */
    if (observer) removeObserver(submission.id, observer)
    await settleTurnObservers(submission.id)
    throw error
  } finally {
    try {
      clearAbortController(submission.id)
      cleanupTurnRuntimeState(submission.id)
    } finally {
      release()
    }
  }
}
