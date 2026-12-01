import { useCallback } from "react"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"

/**
 * The one way to start a chat, for the header's button and the history
 * drawer's. It resolves once the chat is stored and current: a message typed
 * before then would land in the chat the user just left.
 *
 * `focusComposer` hands the caret to the composer afterwards; the drawer turns
 * it off because its own close already does that, and a focus request made
 * while the drawer still traps focus would be lost.
 */
export const useStartNewChat = ({
  focusComposer = true
}: { focusComposer?: boolean } = {}) => {
  const { createSession } = useChatSessions(false)
  return useCallback(async () => {
    await createSession()
    if (focusComposer) chatInputStore.getState().requestFocus()
  }, [createSession, focusComposer])
}
