import {
  Bot,
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  FolderOpen,
  Globe,
  type LucideIcon,
  Loader2,
  MousePointerClick,
  PanelTop,
  Plug,
  RefreshCw,
  Send,
  TriangleAlert
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ModelMenu } from "@/features/model/components/model-menu"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { isEmbeddingModel } from "@/features/model/lib/model-utils"
import { useDataDestinations } from "@/features/privacy/hooks/use-data-destinations"
import type { SettingsTab } from "@/features/settings/settings-registry"
import { useChangedSettings } from "@/features/settings/use-changed-settings"
import {
  testWebSearch,
  type WebSearchTestResult
} from "@/features/web-search/lib/test-web-search"
import { useWebSearchConfig } from "@/features/web-search/stores/web-search-config-store"
import { cn } from "@/lib/class-names"
import { isChatModel } from "@/lib/onboarding/chat-models"
import { ProviderId } from "@/lib/providers/types"
import { RecentChangesCard } from "./recent-changes-card"
import {
  needsAttention,
  type StatusCheck,
  type StatusCheckId,
  type StatusTone,
  useStatusChecks
} from "./use-status-checks"

type Navigate = (tab: SettingsTab, focusId?: string) => void

const CHECK_ICON: Record<StatusCheckId, LucideIcon> = {
  chat: Bot,
  files: FolderOpen,
  pages: PanelTop,
  web: Globe,
  tools: Plug,
  agent: MousePointerClick
}

const TONE_STYLE: Record<
  StatusTone,
  { icon: LucideIcon; tile: string; glyph: string; spin?: boolean }
> = {
  success: {
    icon: Check,
    tile: "bg-tint-success",
    glyph: "text-status-success-text"
  },
  warning: {
    icon: TriangleAlert,
    tile: "bg-tint-warning",
    glyph: "text-status-warning-text"
  },
  danger: {
    icon: CircleAlert,
    tile: "bg-tint-danger",
    glyph: "text-status-danger-text"
  },
  neutral: {
    icon: Loader2,
    tile: "bg-surface-sunken",
    glyph: "text-muted-foreground",
    spin: true
  },
  off: {
    icon: Circle,
    tile: "bg-surface-sunken",
    glyph: "text-muted-foreground"
  }
}

type WebTest =
  | { state: "idle" }
  | { state: "testing"; key: string }
  | { state: "done"; key: string; result: WebSearchTestResult }

/** Runs the same one-result search the Web search page runs, on request only. */
const useWebSearchTest = () => {
  const { config } = useWebSearchConfig()
  const [stored, setTest] = useState<WebTest>({ state: "idle" })
  const abortRef = useRef<AbortController | null>(null)
  const settingsKey = JSON.stringify(config)
  /**
   * A test belongs to the settings it ran with. New settings abort a test
   * still running, and a result for older settings is never shown.
   */
  useEffect(() => () => abortRef.current?.abort(), [settingsKey])
  if (stored.state !== "idle" && stored.key !== settingsKey) {
    setTest({ state: "idle" })
  }

  const run = async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const key = settingsKey
    setTest({ state: "testing", key })
    try {
      const result = await testWebSearch(config, controller.signal)
      if (!controller.signal.aborted) setTest({ state: "done", key, result })
    } catch {
      /** Only an aborted test throws. */
    }
  }
  return { test: stored, run }
}

const ToneTile = ({ tone, id }: { tone: StatusTone; id: StatusCheckId }) => {
  const style = TONE_STYLE[tone]
  const Icon = tone === "off" ? CHECK_ICON[id] : style.icon
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-panel",
        style.tile
      )}>
      <Icon
        className={cn("icon-md", style.glyph, style.spin && "animate-spin")}
      />
    </span>
  )
}

const ChatActions = ({ navigateTo }: { navigateTo: Navigate }) => {
  const { t } = useTranslation()
  const { models, selectedModel, providerCatalogs, isLoading } =
    useProviderModels()
  const hasChatModels = models.some(
    (model) =>
      isChatModel(model) &&
      !isEmbeddingModel(model.name, model.details?.families ?? [])
  )
  const ollama = providerCatalogs[ProviderId.OLLAMA]?.state
  const showDownload =
    !isLoading &&
    !hasChatModels &&
    ollama?.status === "listed" &&
    !ollama.failureCode
  const pickerLabel = t(
    selectedModel ? "settings.home.change_model" : "settings.home.choose_model"
  )
  return (
    <>
      {hasChatModels && (
        <ModelMenu
          tooltipTextContent={pickerLabel}
          trigger={
            <Button type="button" variant="outline" size="sm">
              {pickerLabel}
              <ChevronDown className="icon-sm" />
            </Button>
          }
        />
      )}
      {showDownload && (
        <Button
          type="button"
          size="sm"
          onClick={() => navigateTo("models", "model-download")}>
          {t("settings.model_management.download")}
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => navigateTo("models", "provider-picker")}>
        {t("settings.status.actions.servers")}
      </Button>
    </>
  )
}

const StatusRow = ({
  check,
  navigateTo,
  webTest
}: {
  check: StatusCheck
  navigateTo: Navigate
  webTest: ReturnType<typeof useWebSearchTest>
}) => {
  const { t } = useTranslation()
  const tested =
    check.id === "web" && webTest.test.state === "done"
      ? webTest.test.result
      : null
  const tone: StatusTone = tested
    ? tested.ok
      ? "success"
      : "warning"
    : check.tone
  const detail = tested
    ? tested.ok
      ? t("settings.status.web.tested", { count: tested.count })
      : t(tested.key, tested.params)
    : check.detail
  const attention = needsAttention(tone)

  return (
    <li
      className={cn(
        "flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-4 sm:px-5",
        attention && "bg-tint-warning/40"
      )}>
      <ToneTile tone={tone} id={check.id} />
      <div className="min-w-0 flex-1 basis-56">
        <h3 className="text-sm font-semibold">{check.title}</h3>
        <p
          className={cn(
            "mt-0.5 text-sm wrap-anywhere",
            attention ? "text-foreground" : "text-muted-foreground"
          )}
          role={attention ? "status" : undefined}>
          {detail}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {check.id === "chat" ? (
          <ChatActions navigateTo={navigateTo} />
        ) : (
          <>
            {check.id === "web" && check.tone !== "off" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={webTest.test.state === "testing"}
                onClick={() => void webTest.run()}>
                {webTest.test.state === "testing" && (
                  <Loader2 className="icon-sm animate-spin" />
                )}
                {t(
                  tested
                    ? "settings.status.actions.test_again"
                    : "settings.status.actions.test"
                )}
              </Button>
            )}
            <Button
              type="button"
              variant={check.tone === "off" ? "default" : "outline"}
              size="sm"
              aria-label={t("settings.status.actions.open_named", {
                name: check.title
              })}
              onClick={() => navigateTo(check.tab, check.focusId)}>
              {t(
                check.tone === "off"
                  ? "settings.status.actions.turn_on"
                  : "settings.status.actions.open"
              )}
            </Button>
          </>
        )}
      </div>
    </li>
  )
}

const SideCard = ({
  icon: Icon,
  title,
  body,
  action,
  onAction
}: {
  icon: LucideIcon
  title: string
  body: string
  action: string
  onAction: () => void
}) => (
  <Card className="gap-2 p-4">
    <h3 className="flex items-center gap-2 text-sm font-semibold">
      <Icon className="icon-md text-muted-foreground" />
      {title}
    </h3>
    <p className="text-sm text-muted-foreground">{body}</p>
    <div>
      <Button
        type="button"
        variant="link"
        className="h-auto p-0"
        onClick={onAction}>
        {action}
      </Button>
    </div>
  </Card>
)

export default function SettingsStatusPanel({
  navigateTo,
  agentAvailable
}: {
  navigateTo: Navigate
  agentAvailable: boolean
}) {
  const { t } = useTranslation()
  const status = useStatusChecks({ agentAvailable })
  const { refresh } = useProviderModels()
  const webTest = useWebSearchTest()
  const {
    offDevice,
    loading: destinationsLoading,
    connectorReadFailed,
    providerReadFailed
  } = useDataDestinations()
  const { changed, loading: changedLoading } = useChangedSettings()
  const webFailed =
    webTest.test.state === "done" && !webTest.test.result.ok ? 1 : 0
  const attentionCount = status.attention.length + webFailed
  const anyChecking = status.checks.some((check) => check.tone === "neutral")

  return (
    <section aria-labelledby="settings-status-heading" className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="settings-status-heading"
            className="text-xl font-semibold tracking-tight">
            {t("settings.status.title")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("settings.status.description")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            refresh()
            status.retryConnectors()
          }}>
          <RefreshCw className="icon-sm" />
          {t("settings.status.actions.check_again")}
        </Button>
      </div>

      <output
        aria-live="polite"
        className={cn(
          "flex items-center gap-3 rounded-panel border px-4 py-3 text-sm",
          attentionCount > 0
            ? "border-status-warning/40 bg-tint-warning"
            : "border-border bg-surface-sunken"
        )}>
        {attentionCount > 0 ? (
          <TriangleAlert className="icon-md shrink-0 text-status-warning-text" />
        ) : anyChecking ? (
          <Loader2 className="icon-md shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <Check className="icon-md shrink-0 text-status-success-text" />
        )}
        <span>
          {attentionCount > 0
            ? t("settings.status.summary.attention", { count: attentionCount })
            : anyChecking
              ? t("settings.status.checking")
              : t("settings.status.summary.ok")}
        </span>
      </output>

      <div className="flex flex-wrap items-start gap-5">
        <Card className="min-w-0 flex-[999_1_28rem] gap-0 overflow-hidden p-0">
          <ul className="divide-y divide-border">
            {status.checks.map((check) => (
              <StatusRow
                key={check.id}
                check={check}
                navigateTo={navigateTo}
                webTest={webTest}
              />
            ))}
          </ul>
        </Card>
        <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-4">
          <SideCard
            icon={Send}
            title={t("settings.status.data.title")}
            body={
              providerReadFailed
                ? t("settings.privacy_spine.destinations.providers_read_failed")
                : connectorReadFailed
                  ? t("settings.connectors.list_read_failed")
                  : destinationsLoading
                    ? t("settings.status.checking")
                    : offDevice.length === 0
                      ? t("settings.status.data.none")
                      : t("settings.status.data.some", {
                          count: offDevice.length,
                          hosts: offDevice
                            .slice(0, 3)
                            .map((item) => item.host)
                            .join(", ")
                        })
            }
            action={t("settings.status.data.action")}
            onAction={() => navigateTo("privacy")}
          />
          <RecentChangesCard
            changedCount={changedLoading ? 0 : changed.length}
            onReview={() => navigateTo("all", undefined)}
          />
        </div>
      </div>
    </section>
  )
}
