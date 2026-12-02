import { chatSessionStore } from "./chat-session-store"

let pending: Promise<string> | null = null

/**
 * Create the chat a draft becomes, once. Sending, a context switch and the
 * connector picker can each be first to need a row for an empty panel; they
 * share one creation so a switch flipped just before sending lands on the chat
 * the message goes to, not on a second chat made alongside it.
 */
export const createDraftSession = (
  create: () => Promise<string> = () =>
    chatSessionStore.getState().createSession()
): Promise<string> => {
  pending ??= create().finally(() => {
    pending = null
  })
  return pending
}
