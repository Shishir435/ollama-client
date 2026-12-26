import { useRef } from "react"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import type { Role } from "@/types/chat"

/** A message a search found, by where it lives and what to highlight. */
export interface MessageHitTarget {
  sessionId: string
  messageId?: number
  timestamp: number
  role: Role
  content: string
}

/**
 * Open the chat a search hit is in, scrolled to that message. The chat loads
 * its newest page, so older pages are read until the hit is in view, and the
 * highlight carries the message id the message list scrolls by. Keyword and
 * semantic search both open hits through this, so neither can drop the id.
 */
export const useOpenMessageHit = () => {
  const openRequest = useRef(0)
  const {
    currentSessionId,
    setCurrentSessionId,
    ensureMessageLoaded,
    setHighlightedMessage
  } = useChatSessions(false)

  return async (hit: MessageHitTarget) => {
    const request = ++openRequest.current
    if (hit.sessionId !== currentSessionId) {
      await setCurrentSessionId(hit.sessionId)
      /** The user chose to stay in a temporary chat. */
      if (chatSessionStore.getState().currentSessionId !== hit.sessionId) return
    }
    await ensureMessageLoaded(hit.sessionId, hit.timestamp, hit.messageId)
    /**
     * Paging loads the open chat, so it stops once the user moves on or opens
     * another hit, and once a page adds nothing. A hit without an id has
     * nothing to page towards.
     */
    const stillOpen = () =>
      openRequest.current === request &&
      chatSessionStore.getState().currentSessionId === hit.sessionId
    const loadedPath = () =>
      chatSessionStore
        .getState()
        .sessions.find((session) => session.id === hit.sessionId)?.messages ??
      []
    while (
      hit.messageId !== undefined &&
      stillOpen() &&
      chatSessionStore.getState().hasMoreMessages
    ) {
      const before = loadedPath()
      if (before.some((message) => message.id === hit.messageId)) break
      await chatSessionStore.getState().loadMoreMessages()
      if (loadedPath().length === before.length) break
    }
    if (!stillOpen()) return
    setHighlightedMessage({
      ...(hit.messageId !== undefined ? { id: hit.messageId } : {}),
      role: hit.role,
      content: hit.content
    })
  }
}
