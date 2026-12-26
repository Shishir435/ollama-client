import { stopDurableTurn } from "@/background/durable-turn-runtime"
import { safeSendResponse } from "@/background/lib/runtime-delivery"
import type { ChromeMessage, SendResponseFunction } from "@/types"

/**
 * Stop for a turn whose worker may be gone.
 *
 * The panel also posts its stop on the stream port, but the offscreen document
 * holds the other end of that port too. After the worker dies the port still
 * looks open and the stop reaches nobody. This message starts a new worker.
 */
export const handleStopTurn = (
  message: ChromeMessage,
  sendResponse: SendResponseFunction
): undefined => {
  const requestId = (message.payload as { requestId?: unknown } | undefined)
    ?.requestId
  const valid = typeof requestId === "string" && requestId.length > 0
  if (valid) void stopDurableTurn(requestId)
  safeSendResponse(sendResponse, { success: valid })
}
