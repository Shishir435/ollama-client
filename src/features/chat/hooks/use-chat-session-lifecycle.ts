import { contextSwitchesSaved } from "@/features/chat/hooks/use-chat-context-switch"
import { createDraftSession } from "@/features/sessions/stores/draft-session"
import type { ChatSession } from "@/types"

interface ChatSessionLifecycleOptions {
  currentSessionId: string | null
  sessions: ChatSession[]
  createSession: () => Promise<string>
  setCurrentSessionId: (sessionId: string) => void
  renameSessionTitle: (sessionId: string, title: string) => Promise<void>
}

export const useChatSessionLifecycle = ({
  currentSessionId,
  sessions,
  createSession,
  setCurrentSessionId,
  renameSessionTitle
}: ChatSessionLifecycleOptions) => {
  const ensureSessionId = async (): Promise<string | null> => {
    /** A switch clicked just before sending is saved before the turn reads it. */
    const saved = contextSwitchesSaved()
    if (
      currentSessionId &&
      sessions.some((session) => session.id === currentSessionId)
    ) {
      await saved
      return currentSessionId
    }
    const sessionId = await createDraftSession(createSession)
    setCurrentSessionId(sessionId)
    await contextSwitchesSaved()
    return sessionId
  }

  const autoRenameSession = async (sessionId: string, content: string) => {
    const session = sessions.find((s) => s.id === sessionId)
    if (session?.titleSource === "manual") return
    const currentTitle = session?.title
    // `undefined` means the session was just created (via ensureSessionId) and
    // isn't in this render's `sessions` snapshot yet — its title is still the
    // default "New Chat", so renaming is safe. This is the omnibox path, where
    // a fresh session is created and sent to in the same turn.
    if (currentTitle === "New Chat" || currentTitle === undefined) {
      // Store a generous, mostly-untrimmed title and let CSS handle the visible
      // truncation in the sidebar (see chat-session-item). The 100-char cap only
      // bounds DB/search size; it is not the display width.
      const firstLine = content.split("\n")[0].trim().slice(0, 100)
      if (firstLine) await renameSessionTitle(sessionId, firstLine)
    }
  }

  return { ensureSessionId, autoRenameSession }
}
