import {
  FilePlus2,
  Layers,
  Lightbulb,
  Loader2,
  type LucideIcon,
  Quote,
  ScrollText,
  TextSearch
} from "lucide-react"
import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  recheckSummaryPageFeedback,
  stageSummaryPage
} from "@/features/chat/lib/summary-page"
import {
  chatInputStore,
  useChatInputStore,
  useReadingSummaryPage
} from "@/features/chat/stores/chat-input-store"
import { useSelectionContext } from "@/features/chat/stores/selection-context-store"
import { useFindPageStore } from "@/features/find-by-meaning/stores/find-page-store"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { useChatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { openSettingsFocus } from "@/features/settings/open-settings-focus"
import { useSetting } from "@/hooks/use-setting"
import { isChatTab } from "@/lib/chat-tab"
import { SETTINGS } from "@/lib/storage/settings"
import { ProviderStatusCard } from "./provider-status-card"
import { RatingRequestCard } from "./rating-request-card"

/** What an empty chat shows above the composer: the product, and any blocker. */
export const ChatEmptyState = ({
  onAskAboutFile,
  onOpenContext
}: {
  onAskAboutFile: () => void
  onOpenContext: () => void
}) => {
  const { t } = useTranslation()
  const feedbackId = useId()
  const { items } = useSelectionContext()
  const feedback = useChatInputStore((state) => state.summaryPageFeedback)
  const [devicePageAccess] = useSetting(SETTINGS.TABS_ACCESS)
  const chatPageDisabled = useChatSessionStore(
    (state) =>
      state.sessions.find((session) => session.id === state.currentSessionId)
        ?.contextOverrides?.tabs === false
  )
  useEffect(() => {
    if (
      (feedback?.recovery === "settings" && devicePageAccess) ||
      (feedback?.recovery === "context" &&
        (!chatPageDisabled || !devicePageAccess))
    ) {
      void recheckSummaryPageFeedback(feedback)
    }
  }, [feedback, chatPageDisabled, devicePageAccess])
  const readingPage = useReadingSummaryPage()
  const { status } = useProviderModels()
  const setFindOpen = useFindPageStore((state) => state.setOpen)
  /** Kept through a background check, like the status card above it. */
  const [settled, setSettled] = useState(status)
  if (status !== "loading" && status !== settled) setSettled(status)
  const [config, setConfig, { isLoading: configLoading }] = useSetting(
    SETTINGS.CONTENT_EXTRACTION_CONFIG
  )

  /** A chip fills the composer and focuses it; it never sends on its own. */
  const fillComposer = (text: string) => {
    const store = chatInputStore.getState()
    if (!store.input.trim()) store.setInput(text)
    store.requestFocus()
  }

  const summarizePage = () => {
    void stageSummaryPage(
      t("welcome.prompts.summarize.text"),
      t("tabs.inspector.untitled")
    )
  }

  const actions: {
    label: string
    icon: LucideIcon
    run: () => void
    /** What it is doing, while it runs. */
    busy?: string
  }[] = [
    {
      label: t("welcome.prompts.summarize.label"),
      icon: ScrollText,
      run: summarizePage,
      busy: readingPage && t(`welcome.prompts.summarize.reading_${readingPage}`)
    },
    /** A chat in a full tab has no page beside it to show matches in. */
    isChatTab()
      ? {
          label: t("welcome.prompts.brainstorm.label"),
          icon: Lightbulb,
          run: () => fillComposer(t("welcome.prompts.brainstorm.text"))
        }
      : {
          label: t("find_page.title"),
          icon: TextSearch,
          run: () => setFindOpen(true)
        },
    {
      label: t("welcome.prompts.file.label"),
      icon: FilePlus2,
      run: onAskAboutFile
    },
    items.length > 0
      ? {
          label: t("welcome.prompts.explain.label"),
          icon: Quote,
          run: () => fillComposer(t("welcome.prompts.explain.text"))
        }
      : {
          label: t("settings.nav.pages.browser"),
          icon: Layers,
          run: onOpenContext
        }
  ]

  const recoveryAction = feedback?.recovery
  const recovery =
    recoveryAction === "retry"
      ? { label: t("common.actions.retry"), run: summarizePage }
      : recoveryAction === "context"
        ? { label: t("chat.context.rows.tabs"), run: onOpenContext }
        : recoveryAction === "settings"
          ? {
              label: t("settings.shortcuts.open_settings"),
              run: () => void openSettingsFocus("browser-tab-access")
            }
          : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-4 overflow-auto px-3 py-4 scrollbar-none @sm:gap-6 @sm:px-4">
      <div className="flex flex-col items-center gap-1 text-center text-balance">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t("welcome.title")}
        </h1>
        {status === "ready" && (
          <p className="max-w-xs text-sm text-muted-foreground">
            {t("welcome.prompts.hint")}
          </p>
        )}
      </div>
      <ProviderStatusCard />
      {(settled === "error" || settled === "empty") && !isChatTab() && (
        <div className="flex w-full max-w-sm flex-col items-center gap-1">
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => setFindOpen(true)}>
            <TextSearch aria-hidden className="icon-sm" />
            {t("find_page.title")}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("find_page.no_model_needed")}
          </p>
        </div>
      )}
      {(status === "ready" || feedback) && (
        <div className="flex w-full max-w-sm flex-col items-center gap-3">
          {status === "ready" && (
            <fieldset className="grid w-full min-w-0 grid-cols-1 gap-1.5 border-0 p-0 @xs:grid-cols-2">
              <legend className="sr-only">{t("welcome.prompts.label")}</legend>
              {actions.map(({ label, icon: Icon, run, busy }) => (
                <Button
                  key={label}
                  type="button"
                  variant="outline"
                  className="h-auto min-h-10 justify-start gap-2 whitespace-normal border-border bg-transparent px-2 py-2 text-left @sm:px-3"
                  disabled={Boolean(busy)}
                  aria-describedby={
                    run === summarizePage && feedback ? feedbackId : undefined
                  }
                  onClick={run}>
                  {busy ? (
                    <Loader2
                      aria-hidden
                      className="icon-sm text-muted-foreground motion-safe:animate-spin"
                    />
                  ) : (
                    <Icon
                      aria-hidden
                      className="icon-sm text-muted-foreground"
                    />
                  )}
                  {busy ? <output>{busy}</output> : label}
                </Button>
              ))}
            </fieldset>
          )}
          {feedback && (
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-control border border-border px-2.5 py-1.5">
              <p
                id={feedbackId}
                role="alert"
                className="text-center text-xs text-muted-foreground">
                {t(feedback.messageKey)}
              </p>
              {recovery && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={recovery.run}>
                  {recovery.label}
                </Button>
              )}
            </div>
          )}
          {status === "ready" && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Switch
                size="sm"
                checked={config.selectionActionsEnabled}
                /** A write before the stored config loads would replace it with defaults. */
                disabled={configLoading}
                onCheckedChange={(checked) =>
                  setConfig((prev) => ({
                    ...prev,
                    selectionActionsEnabled: checked,
                    showSelectionButton: checked
                  }))
                }
              />
              {t("welcome.selection_actions")}
            </label>
          )}
        </div>
      )}
      {status === "ready" && !feedback && <RatingRequestCard />}
    </div>
  )
}
