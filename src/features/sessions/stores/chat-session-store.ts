import { create } from "zustand"
import {
  discardComposerDraft,
  selectComposerDraft,
  whileOpeningChat
} from "@/features/chat/stores/chat-input-store"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatSessionState } from "@/types"
import { createChatSessionListActions } from "./chat-session-list-actions"
import { createChatSessionMessageActions } from "./chat-session-message-actions"
import { announceWrites } from "./session-sync"
import { releaseTemporaryChat } from "./temporary-chat"

const createListActions = (
  ...store: Parameters<typeof createChatSessionListActions>
) => {
  const actions = createChatSessionListActions(...store)
  return {
    ...actions,
    createSession: () => whileOpeningChat(actions.createSession),
    createTemporarySession: () =>
      whileOpeningChat(actions.createTemporarySession)
  }
}

export const chatSessionStore = create<ChatSessionState>((set, get) => ({
  sessions: [],
  currentSessionId: null,
  hasSession: false,
  hydrated: false,
  highlightedMessage: null,
  hasMoreMessages: false,
  ...announceWrites(createListActions(set, get)),
  ...announceWrites(createChatSessionMessageActions(set, get))
}))

/** Components subscribe through this name: React Compiler caches a call it cannot tell is a hook. */
export const useChatSessionStore = chatSessionStore

/** Switch synchronously so a selection handoff can fill the new chat before React renders it. */
chatSessionStore.subscribe((state, previous) => {
  if (state.currentSessionId !== previous.currentSessionId) {
    const id = state.currentSessionId
    const isNew =
      id !== null && !previous.sessions.some((session) => session.id === id)
    selectComposerDraft(id, isNew && !isTemporaryChatId(id), isNew)
  }
  if (state.sessions.length < previous.sessions.length) {
    const remaining = new Set(state.sessions.map((session) => session.id))
    for (const session of previous.sessions) {
      if (!remaining.has(session.id)) discardComposerDraft(session.id)
    }
  }
  /** A temporary chat ends the moment it is no longer the open one, however that came about. */
  const left = previous.currentSessionId
  if (left !== state.currentSessionId && isTemporaryChatId(left)) {
    releaseTemporaryChat(left)
    chatSessionStore.setState((current) => ({
      sessions: current.sessions.filter((session) => session.id !== left)
    }))
  }
})

export { useChatSessions } from "./chat-session-selectors"
