import {
  MessageCircleDashed,
  SquareArrowOutUpRight,
  SquarePen,
  TextSearch
} from "lucide-react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { SettingsButton } from "@/components/settings-button"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"
import { useFindPageStore } from "@/features/find-by-meaning/stores/find-page-store"
import { ChatSessionSelector } from "@/features/sessions/components/chat-session-selector"
import { useStartNewChat } from "@/features/sessions/hooks/use-start-new-chat"
import { useStartTemporaryChat } from "@/features/sessions/hooks/use-start-temporary-chat"
import {
  useChatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import { isChatTab, openChatTab } from "@/lib/chat-tab"
import { logger } from "@/lib/logger"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatMessage } from "@/types"
import { SessionMetricsBar } from "./session-metrics-bar"

const EMPTY_MESSAGES: ChatMessage[] = []

/** Only the metrics read streaming message state; the header keeps stable props. */
const CurrentSessionMetrics = () => {
  const messages =
    useChatSessionStore(
      (state) =>
        state.sessions.find((session) => session.id === state.currentSessionId)
          ?.messages
    ) ?? EMPTY_MESSAGES
  return <SessionMetricsBar messages={messages} />
}

/**
 * Give the title all space left after the fixed header actions. `dock` is the
 * wide chat tab's column for the chat list, which is a drawer without it.
 */
export const ChatHeader = memo(({ dock }: { dock?: HTMLElement | null }) => {
  const { currentSessionId } = useChatSessions(false)
  const [showSessionMetrics] = useSessionMetricsPreference()
  const { t } = useTranslation()
  const startNewChat = useStartNewChat()
  const startTemporaryChat = useStartTemporaryChat()
  const setFindOpen = useFindPageStore((state) => state.setOpen)

  return (
    <div className="sticky top-0 z-30 shrink-0 border-b border-border-subtle bg-surface-chat px-1.5 py-1 @lg:px-3">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-0.5">
        <div className="flex min-w-0 items-center gap-1">
          <ChatSessionSelector dock={dock} />
        </div>
        <div className="flex min-w-0 justify-center">
          {currentSessionId && showSessionMetrics && <CurrentSessionMetrics />}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-0.5">
          {/** A chat in a full tab has no page beside it to show matches in. */}
          {!isChatTab() && (
            <TooltipActionButton
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              onClick={() => setFindOpen(true)}
              label={t("find_page.title")}
              icon={<TextSearch className="icon-xs" />}
            />
          )}
          <TooltipActionButton
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            onClick={() => void startNewChat()}
            label={t("sessions.selector.create_new")}
            icon={<SquarePen className="icon-xs" />}
          />
          <TooltipActionButton
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            onClick={() => void startTemporaryChat()}
            label={t("temporary_chat.start")}
            icon={<MessageCircleDashed className="icon-xs" />}
          />
          {!isChatTab() && !isTemporaryChatId(currentSessionId) && (
            <TooltipActionButton
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              onClick={() => {
                openChatTab(currentSessionId).catch((error) =>
                  logger.warn("Failed to open the chat tab", "ChatHeader", {
                    error
                  })
                )
              }}
              label={t("chat.open_in_tab")}
              icon={<SquareArrowOutUpRight className="icon-xs" />}
            />
          )}
          <SettingsButton
            showText={false}
            variant="ghost"
            size="icon"
            className="shrink-0"
          />
        </div>
      </div>
    </div>
  )
})
