import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { getMessageTreeBySession } from "@/lib/repositories/chat-history"
import type { ChatMessage } from "@/types"

const inStore = (sessionId: string): ChatMessage[] =>
  chatSessionStore.getState().sessions.find(({ id }) => id === sessionId)
    ?.messages ?? []

/**
 * The open chat's messages, read now when the panel does not have them yet. A
 * chat is opened before its messages arrive, and a turn sent in between would
 * start a second branch at the top and reach the model without its history.
 *
 * Throws when the chat has messages that cannot be read. Tries twice, because
 * a refresh that starts meanwhile cancels the first read.
 */
export const readShownMessages = async (
  sessionId: string
): Promise<ChatMessage[]> => {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (inStore(sessionId).length > 0) return inStore(sessionId)
    if ((await getMessageTreeBySession(sessionId)).length === 0) return []
    await chatSessionStore.getState().loadSessionMessages(sessionId)
  }
  const shown = inStore(sessionId)
  if (shown.length === 0) throw new Error("The chat's messages did not load")
  return shown
}
