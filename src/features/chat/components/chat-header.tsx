import { SquarePen, VenetianMask } from "lucide-react"
import { lazy, Suspense, useState, memo, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { SettingsButton } from "@/components/settings-button"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"
import { ChatSessionSelector } from "@/features/sessions/components/chat-session-selector"
import { useStartNewChat } from "@/features/sessions/hooks/use-start-new-chat"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import type { ChatMessage } from "@/types"
import { SessionMetricsBar } from "./session-metrics-bar"

const TemporaryChat = lazy(() => import("./temporary-chat"))
const EMPTY_MESSAGES: ChatMessage[] = []

/** Only the metrics read streaming message state; the header keeps stable props. */
const CurrentSessionMetrics = () => {
  const messages =
    chatSessionStore(
      (state) =>
        state.sessions.find((session) => session.id === state.currentSessionId)
          ?.messages
    ) ?? EMPTY_MESSAGES
  return <SessionMetricsBar messages={messages} />
}

/** Give the title all space left after the fixed header actions. */
export const ChatHeader = memo(({ leading }: { leading?: ReactNode } = {}) => {
  const { currentSessionId } = useChatSessions(false)
  const [showSessionMetrics] = useSessionMetricsPreference()
  const { t } = useTranslation()
  const startNewChat = useStartNewChat()
  const [temporary, setTemporary] = useState(false)

  return (
    <div className="sticky top-0 z-30 shrink-0 border-b border-border-subtle bg-surface-chat px-1.5 py-1 @lg:px-3">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-0.5">
        <div className="flex min-w-0 items-center gap-1">
          {leading}
          <ChatSessionSelector />
        </div>
        <div className="flex min-w-0 justify-center">
          {currentSessionId && showSessionMetrics && <CurrentSessionMetrics />}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-0.5">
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
            label={t("smart.private")}
            icon={VenetianMask}
            iconClassName="icon-sm"
            variant="ghost"
            size="icon"
            onClick={() => setTemporary(true)}
          />
          {temporary && (
            <Suspense fallback={null}>
              <TemporaryChat onClose={() => setTemporary(false)} />
            </Suspense>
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
