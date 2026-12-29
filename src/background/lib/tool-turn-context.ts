import type { PageDocument } from "@ollama-client/contracts/context"
import type { DurableContextOptions } from "@/application/context/context-contract"
import type { ToolContext } from "@/lib/tools/types"
import type { ChatWithModelMessage } from "@/types"

/**
 * A tab can stay ticked for hours without being read again, so only text read
 * shortly before the message stands in for what its tab shows.
 */
const JUST_READ_MS = 5 * 60_000

export const pagesJustRead = (
  {
    hasTabContext,
    tabDocuments
  }: Pick<DurableContextOptions, "hasTabContext" | "tabDocuments">,
  sentAt: number
): PageDocument[] =>
  hasTabContext
    ? tabDocuments.filter(
        ({ capturedAt }) =>
          capturedAt !== undefined && sentAt - capturedAt <= JUST_READ_MS
      )
    : []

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
      : {}),
    ...(payload.userText?.trim() ? { question: payload.userText } : {}),
    ...(payload.pages?.length ? { pages: payload.pages } : {})
  }
}
