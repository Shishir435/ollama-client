import { create } from "zustand"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { leaseTemporaryChat } from "@/lib/persistence/temporary-chat-lease"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatSessionState } from "@/types"

/**
 * The panel's side of a temporary chat: holding it open, asking before it is
 * lost, and letting go of it. Where its content lives is the database owner's
 * business.
 */

const leases = new Map<string, () => void>()

export const holdTemporaryChat = async (chatId: string): Promise<void> => {
  leases.set(chatId, await leaseTemporaryChat(chatId))
}

/** The chat is over; the database owner forgets it. */
export const releaseTemporaryChat = (chatId: string): void => {
  leases.get(chatId)?.()
  leases.delete(chatId)
}

/** Open while the user is being asked whether to leave. */
const leaveQuestionStore = create<{ answer?: (leave: boolean) => void }>(
  () => ({})
)
/** Components subscribe through this name: React Compiler caches a call it cannot tell is a hook. */
export const useLeaveQuestion = leaveQuestionStore

/** The chat the user already agreed to leave, so one step asks once. */
let agreedToLeave: string | null = null

/** Leave this chat without asking: nothing in it is lost. */
export const allowLeaving = (chatId: string): void => {
  agreedToLeave = chatId
}

type OpenChat = Pick<ChatSessionState, "currentSessionId" | "sessions">

/** Whether leaving now would lose messages, an answer in progress or a draft. */
export const wouldLoseTemporaryChat = ({
  currentSessionId,
  sessions
}: OpenChat): boolean => {
  if (!isTemporaryChatId(currentSessionId)) return false
  if (currentSessionId === agreedToLeave) return false
  const { isLoading, isStreaming } = loadStreamStore.getState()
  return (
    isLoading ||
    isStreaming ||
    chatInputStore.getState().input.trim() !== "" ||
    Boolean(
      sessions.find((session) => session.id === currentSessionId)?.messages
        ?.length
    )
  )
}

/** Resolves true when the open chat may be left, asking only if it holds something. */
export const confirmLeavingTemporaryChat = async (
  chat: OpenChat
): Promise<boolean> => {
  if (!wouldLoseTemporaryChat(chat)) return true
  leaveQuestionStore.getState().answer?.(false)
  const leave = await new Promise<boolean>((resolve) =>
    leaveQuestionStore.setState({ answer: resolve })
  )
  leaveQuestionStore.setState({ answer: undefined })
  if (leave && chat.currentSessionId) allowLeaving(chat.currentSessionId)
  return leave
}
