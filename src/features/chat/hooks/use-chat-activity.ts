import { useTranslation } from "react-i18next"
import {
  isAnsweringIn,
  loadStreamStore,
  useIsAnsweringIn,
  useLoadStream
} from "@/features/chat/stores/load-stream-store"
import {
  chatSessionStore,
  useChatSessionStore
} from "@/features/sessions/stores/chat-session-store"
import { useToast } from "@/hooks/use-toast"

/**
 * The answer running in the chat on screen. A panel writes one answer at a
 * time, and it goes on when the user opens another chat, which must not look
 * busy itself.
 */
export const useChatActivity = () => {
  const { isLoading, isStreaming } = useLoadStream()
  const here = useIsAnsweringIn(
    useChatSessionStore((state) => state.currentSessionId)
  )
  return { isLoading: isLoading && here, isStreaming: isStreaming && here }
}

export const isAnsweringElsewhere = (): boolean => {
  const state = loadStreamStore.getState()
  return (
    (state.isLoading || state.isStreaming) &&
    !isAnsweringIn(state, chatSessionStore.getState().currentSessionId)
  )
}

/** Says why a new turn has to wait, and returns true when it does. */
export const useRefuseWhileAnsweringElsewhere = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  return (): boolean => {
    if (!isAnsweringElsewhere()) return false
    toast({
      title: t("chat.errors.answering_elsewhere_title"),
      description: t("chat.errors.answering_elsewhere_description")
    })
    return true
  }
}
