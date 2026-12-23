import { useEffect } from "react"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { syncFromStorage } from "@/features/sessions/stores/session-sync"
import { addressedChat, chatTabHash, isChatTab } from "@/lib/chat-tab"

const writeAddress = (sessionId: string | null) => {
  if (addressedChat() === sessionId) return
  const { pathname, search } = window.location
  window.history.replaceState(
    null,
    "",
    `${pathname}${search}${chatTabHash(sessionId)}`
  )
}

/** The chat another surface asked this tab for; it may be newer than this list. */
const openAddressedChat = async () => {
  const asked = addressedChat()
  const known = () =>
    chatSessionStore.getState().sessions.some(({ id }) => id === asked)
  if (asked && !known()) await syncFromStorage(chatSessionStore)
  const { currentSessionId, setCurrentSessionId } = chatSessionStore.getState()
  if (asked && asked !== currentSessionId && known()) setCurrentSessionId(asked)
  else writeAddress(currentSessionId)
}

/** Keeps a chat tab's address and the chat it shows the same, both ways. */
export const useChatTabAddress = () => {
  useEffect(() => {
    if (!isChatTab()) return
    const onHashChange = () => void openAddressedChat()
    window.addEventListener("hashchange", onHashChange)
    const unsubscribe = chatSessionStore.subscribe((state, previous) => {
      if (state.currentSessionId !== previous.currentSessionId)
        writeAddress(state.currentSessionId)
    })
    return () => {
      window.removeEventListener("hashchange", onHashChange)
      unsubscribe()
    }
  }, [])
}
