import type { PageDocument } from "@ollama-client/contracts/context"
import type { ModelsPrimePromptRequest } from "@ollama-client/contracts/model-rpc"
import type { ChatConfig } from "@/features/chat/hooks/use-chat-config"
import type { ChatMessage } from "@/types"

/** Above this a page is certainly not sent whole; the worker decides exactly. */
const MAX_PAGE_CHARS = 8000
const MAX_MESSAGES = 1000

interface DraftState {
  busy: boolean
  config: ChatConfig
  sessionId: string | null
  messages: ChatMessage[]
  /** Attached files change which tools are offered, and their text is not known here. */
  hasAttachments: boolean
  /** A site rule keeps some pages from being sent; the send checks it page by page. */
  hasPageRules: boolean
  pages: { documents: PageDocument[]; text: string }
}

/** What the worker needs to read the next prompt's start, or null when it should not. */
export const primingRequest = ({
  busy,
  config,
  sessionId,
  messages,
  hasAttachments,
  hasPageRules,
  pages
}: DraftState): ModelsPrimePromptRequest | null => {
  const model = config.selectedModelRef
  if (busy || !model?.modelId || config.selectionConflictModel) return null
  if (hasAttachments) return null
  const messageIds = messages
    .filter((message) => !message.metrics?.permissionNotice)
    .map((message) => message.id)
  /** A message still being saved has no id yet, so the history is not settled. */
  if (
    messageIds.length > MAX_MESSAGES ||
    !messageIds.every((id) => typeof id === "number")
  )
    return null
  const sendsPage =
    !hasPageRules &&
    pages.documents.length > 0 &&
    pages.text.trim().length > 0 &&
    pages.text.length <= MAX_PAGE_CHARS
  return {
    modelId: model.modelId,
    providerId: model.providerId,
    ...(sessionId ? { sessionId } : {}),
    messageIds,
    groundedOnlyMode: config.groundedOnlyMode,
    ...(sendsPage
      ? {
          page: {
            documents: pages.documents.map(({ id, title, content }) => ({
              id,
              title,
              content
            })),
            text: pages.text,
            maxTabContextChars: config.maxTabContextChars,
            maxRagContextChars: config.maxRagContextChars
          }
        }
      : {})
  }
}
