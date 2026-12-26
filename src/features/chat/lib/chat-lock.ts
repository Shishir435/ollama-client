import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { logger } from "@/lib/logger"
import { getSession } from "@/lib/repositories/chat-history"
import { isChatAnswering } from "@/lib/repositories/turn-runs"
import type { ChatMessage } from "@/types"

/** Long enough for a surface whose answer just ended to let go. */
const WAIT_MS = 500

/** Long enough for an answer this surface saw end to be saved. */
const SETTLE_MS = 2000
const SETTLE_CHECK_MS = 50

/**
 * Take one chat for this page. Every surface asks the same lock manager, and a
 * page that closes gives its locks back, so a lock cannot be left behind.
 *
 * Resolves to the function that lets go, or `null` when another surface keeps
 * the chat. A browser that cannot lock still lets the user send.
 */
export const lockChat = (sessionId: string): Promise<(() => void) | null> =>
  new Promise((resolve) => {
    const waiting = new AbortController()
    const timer = setTimeout(() => waiting.abort(), WAIT_MS)
    const request = async () =>
      navigator.locks.request(
        `ollama-client:chat-turn:${sessionId}`,
        { signal: waiting.signal },
        () =>
          new Promise<void>((unlock) => {
            clearTimeout(timer)
            resolve(unlock)
          })
      )
    request().catch((error: unknown) => {
      clearTimeout(timer)
      if (waiting.signal.aborted) {
        resolve(null)
        return
      }
      logger.warn("Could not lock a chat", "ChatLock", { error })
      resolve(() => undefined)
    })
  })

/**
 * True when the saved chat still ends at `shownLeafId`. When it does not, the
 * chat is read again so the user sees what another surface added. A chat that
 * cannot be read is left to the save that follows, which reports the failure.
 */
export const isShownBranchCurrent = async (
  sessionId: string,
  shownLeafId: number | string | undefined
): Promise<boolean> => {
  if (shownLeafId === undefined) return true
  try {
    const saved = (await getSession(sessionId))?.currentLeafId
    if (saved === undefined || String(saved) === String(shownLeafId))
      return true
    await chatSessionStore
      .getState()
      .loadSessionMessages(sessionId, { refresh: true })
  } catch (error) {
    logger.warn("Could not check where a chat ends", "ChatLock", { error })
    return true
  }
  /** A saved pointer to a removed message is replaced as the chat is read. */
  const shown = chatSessionStore
    .getState()
    .sessions.find(({ id }) => id === sessionId)?.messages
  return String(shown?.at(-1)?.id) === String(shownLeafId)
}

/**
 * True when no answer is being written in the chat, and `last` is the finished
 * text. The background goes on answering after the panel that asked has closed
 * and let go of the lock; a question sent meanwhile would run beside that
 * answer and carry half of it as history.
 */
export const isAnswerSettled = async (
  sessionId: string,
  last: ChatMessage | undefined
): Promise<boolean> => {
  const shownUnfinished = last?.role === "assistant" && last.done === false
  try {
    const deadline = Date.now() + (shownUnfinished ? 0 : SETTLE_MS)
    while (await isChatAnswering(sessionId)) {
      if (Date.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, SETTLE_CHECK_MS))
    }
    if (!shownUnfinished) return true
    /** It may have ended since it was read here. One nobody finishes stays as it is. */
    await chatSessionStore
      .getState()
      .loadSessionMessages(sessionId, { refresh: true })
    const now = chatSessionStore
      .getState()
      .sessions.find(({ id }) => id === sessionId)
      ?.messages?.at(-1)
    return now !== undefined && now.id === last.id && now.done === false
  } catch (error) {
    logger.warn("Could not check for a running answer", "ChatLock", { error })
    return true
  }
}
