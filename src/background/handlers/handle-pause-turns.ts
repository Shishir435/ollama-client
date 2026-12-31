import { safeSendResponse } from "@/background/lib/runtime-delivery"
import {
  executingTurnIds,
  pauseTurns,
  resumeTurns
} from "@/background/turns/turn-execution"
import { stopDurableTurn } from "@/background/turns/turn-recovery"
import type { ChromeMessage, SendResponseFunction } from "@/types"

/**
 * Restoring a backup replaces every chat row. A turn still running would then
 * write its answer over a restored message with the same number, so running
 * turns are stopped first and new ones wait.
 */
export const handlePauseTurns = (
  message: ChromeMessage,
  sendResponse: SendResponseFunction
): true => {
  const paused =
    (message.payload as { paused?: unknown } | undefined)?.paused === true
  const work = paused
    ? pauseTurns(() =>
        Promise.allSettled(executingTurnIds().map(stopDurableTurn))
      )
    : Promise.resolve(resumeTurns())
  void work.finally(() => safeSendResponse(sendResponse, { success: true }))
  return true
}
