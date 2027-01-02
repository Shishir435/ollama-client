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
 * turns are stopped first and new ones wait. Those that waited run afterwards
 * only if the rows they were sent with are still there.
 */
export const handlePauseTurns = (
  message: ChromeMessage,
  sendResponse: SendResponseFunction
): true => {
  const payload = message.payload as
    | { paused?: unknown; rowsReplaced?: unknown }
    | undefined
  const paused = payload?.paused === true
  const work = paused
    ? pauseTurns(() =>
        Promise.allSettled(executingTurnIds().map(stopDurableTurn))
      )
    : Promise.resolve(resumeTurns(payload?.rowsReplaced === true))
  void work.finally(() => safeSendResponse(sendResponse, { success: true }))
  return true
}
