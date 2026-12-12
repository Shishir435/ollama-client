import type { ToolContext } from "@/lib/tools/types"
import type { ChatWithModelMessage } from "@/types"

export const buildToolContext = (
  msg: ChatWithModelMessage,
  signal: AbortSignal,
  disabledConnectorIds?: readonly string[]
): ToolContext => {
  const { payload } = msg
  return {
    ...(disabledConnectorIds?.length ? { disabledConnectorIds } : {}),
    retrievalPolicy: payload.retrievalPolicy,
    signal,
    sessionId: payload.sessionId,
    model: payload.model,
    ...(payload.providerId ? { providerId: payload.providerId } : {}),
    ...(payload.browserTabId !== undefined
      ? { browserTabId: payload.browserTabId }
      : {})
  }
}
