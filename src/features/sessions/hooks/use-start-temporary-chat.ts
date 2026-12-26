import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { wouldLoseTemporaryChat } from "@/features/sessions/stores/temporary-chat"
import { useToast } from "@/hooks/use-toast"
import { logger } from "@/lib/logger"
import { isTemporaryChatId } from "@/lib/temporary-chat"

/** Open a temporary chat and hand the caret to the composer. */
export const useStartTemporaryChat = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  return useCallback(async () => {
    const chat = chatSessionStore.getState()
    /** One that is still empty is already what was asked for. */
    if (
      !isTemporaryChatId(chat.currentSessionId) ||
      wouldLoseTemporaryChat(chat)
    ) {
      try {
        await chat.createTemporarySession()
      } catch (error) {
        logger.error("Failed to start a temporary chat", "TemporaryChat", {
          error
        })
        toast({
          variant: "destructive",
          title: t("chat.errors.chat_create_failed_title"),
          description: t("chat.errors.chat_create_failed_description")
        })
        return
      }
    }
    chatInputStore.getState().requestFocus()
  }, [t, toast])
}
