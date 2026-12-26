import { useEffect } from "react"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { syncFromStorage } from "@/features/sessions/stores/session-sync"
import { addressedChat, chatTabHash, isChatTab } from "@/lib/chat-tab"
import { isTemporaryChatId } from "@/lib/temporary-chat"

/** The browser saves addresses to disk, so one never names a temporary chat. */
const writeAddress = (current: string | null) => {
  const sessionId = isTemporaryChatId(current) ? null : current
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
  /** Waits for the user when that means leaving a temporary chat. */
  if (asked && asked !== currentSessionId && known())
    await setCurrentSessionId(asked)
  writeAddress(chatSessionStore.getState().currentSessionId)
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
