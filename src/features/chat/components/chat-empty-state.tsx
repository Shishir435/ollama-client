import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { stageSummaryPage } from "@/features/chat/lib/summary-page"
import {
  chatInputStore,
  useReadingSummaryPage
} from "@/features/chat/stores/chat-input-store"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { useSetting } from "@/hooks/use-setting"
import { useToast } from "@/hooks/use-toast"
import { SETTINGS } from "@/lib/storage/settings"
import { ProviderStatusCard } from "./provider-status-card"

const PROMPT_KEYS = ["summarize", "explain", "file", "brainstorm"] as const

/** What an empty chat shows above the composer: the product, and any blocker. */
export const ChatEmptyState = ({
  onAskAboutFile
}: {
  onAskAboutFile: () => void
}) => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const readingPage = useReadingSummaryPage()
  const { status } = useProviderModels()
  const [config, setConfig, { isLoading: configLoading }] = useSetting(
    SETTINGS.CONTENT_EXTRACTION_CONFIG
  )

  /** A chip fills the composer and focuses it; it never sends on its own. */
  const fillComposer = (text: string) => {
    const store = chatInputStore.getState()
    store.setInput(text)
    store.requestFocus()
  }

  const summarizePage = async () => {
    const issue = await stageSummaryPage(
      t("welcome.prompts.summarize.text"),
      t("tabs.inspector.untitled")
    )
    if (issue) toast({ description: t(issue) })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-auto px-4 py-6 scrollbar-none">
      <div className="flex flex-col items-center gap-1 text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t("welcome.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("welcome.subtitle")}</p>
      </div>
      <ProviderStatusCard />
      {status === "ready" && (
        <div className="flex w-full max-w-sm flex-col items-center gap-3">
          <fieldset className="flex min-w-0 flex-wrap justify-center gap-1.5 border-0 p-0">
            <legend className="sr-only">{t("welcome.prompts.label")}</legend>
            {PROMPT_KEYS.map((key) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                size="sm"
                className="rounded-chip"
                disabled={key === "summarize" && readingPage}
                onClick={
                  key === "file"
                    ? onAskAboutFile
                    : key === "summarize"
                      ? () => void summarizePage()
                      : () => fillComposer(t(`welcome.prompts.${key}.text`))
                }>
                {t(`welcome.prompts.${key}.label`)}
              </Button>
            ))}
          </fieldset>
          <p className="text-center text-xs text-muted-foreground">
            {t("welcome.prompts.hint")}
          </p>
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
        </div>
      )}
    </div>
  )
}
