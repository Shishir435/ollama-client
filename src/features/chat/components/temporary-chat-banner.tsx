import { MessageCircleDashed } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import {
  useLeaveQuestion,
  wouldLoseTemporaryChat
} from "@/features/sessions/stores/temporary-chat"
import { useToast } from "@/hooks/use-toast"
import { logger } from "@/lib/logger"

/** The page closes without waiting, so the browser has to be the one to ask. */
const warnBeforeClosing = (event: BeforeUnloadEvent) => {
  if (wouldLoseTemporaryChat(chatSessionStore.getState()))
    event.preventDefault()
}

/** Says what a temporary chat is for as long as one is open, and saves it on request. */
export const TemporaryChatBanner = ({
  hasMessages,
  busy,
  onKeep
}: {
  hasMessages: boolean
  /** An answer is on its way; it has to finish before the chat can be saved. */
  busy: boolean
  /** Resolves false when nothing was saved because the chat was busy. */
  onKeep: () => Promise<boolean>
}) => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [keeping, setKeeping] = useState(false)

  useEffect(() => {
    window.addEventListener("beforeunload", warnBeforeClosing)
    return () => window.removeEventListener("beforeunload", warnBeforeClosing)
  }, [])

  const keep = async () => {
    setKeeping(true)
    try {
      if (await onKeep()) toast({ description: t("temporary_chat.kept") })
    } catch (error) {
      logger.error("Failed to keep a temporary chat", "TemporaryChat", {
        error
      })
      toast({
        variant: "destructive",
        description: t("temporary_chat.keep_failed")
      })
    }
    setKeeping(false)
  }

  return (
    <section
      aria-label={t("temporary_chat.label")}
      className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface-sunken px-3 py-1.5 text-xs text-muted-foreground">
      <MessageCircleDashed className="icon-xs shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        {hasMessages
          ? t("temporary_chat.not_saved")
          : t("temporary_chat.notice")}
      </p>
      {hasMessages && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 shrink-0 text-xs"
          disabled={busy || keeping}
          onClick={() => void keep()}>
          {t("temporary_chat.keep")}
        </Button>
      )}
    </section>
  )
}

/** Asked whenever something is about to end a temporary chat that holds something. */
export const LeaveTemporaryChatDialog = () => {
  const { t } = useTranslation()
  const answer = useLeaveQuestion((state) => state.answer)
  return (
    <ConfirmActionDialog
      open={answer !== undefined}
      onOpenChange={(open) => {
        if (!open) answer?.(false)
      }}
      title={t("temporary_chat.leave_title")}
      description={t("temporary_chat.leave_description")}
      confirmLabel={t("temporary_chat.leave_confirm")}
      destructive
      onConfirm={() => answer?.(true)}
    />
  )
}
