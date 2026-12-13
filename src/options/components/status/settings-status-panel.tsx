import {
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  FolderOpen,
  Globe,
  type LucideIcon,
  Loader2,
  PanelTop,
  Plug,
  RefreshCw,
  Server,
  ShieldCheck,
  TriangleAlert
} from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { ProviderIcon } from "@/components/icons/provider-icon"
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
import { getProviderDisplayName } from "@/lib/providers/registry"
import { ProviderId } from "@/lib/providers/types"
import { STATUS_STYLES } from "@/lib/ui-status"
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
  tools: Plug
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

const ChatModelCard = ({
  check,
  navigateTo
}: {
  check: StatusCheck
  navigateTo: Navigate
}) => {
  const { t } = useTranslation()
  const {
    models,
    selectedModel,
    selectedProviderId,
    providerCatalogs,
    isLoading
  } = useProviderModels()
  const providerName =
    providerCatalogs[selectedProviderId]?.providerName ??
    getProviderDisplayName(selectedProviderId)
  const tone = check.tone === "off" ? "neutral" : check.tone
  const attention = needsAttention(tone)
  const StatusIcon = tone === "danger" ? CircleAlert : TriangleAlert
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
    <Card
      className={cn(
        "flex-row flex-wrap items-center gap-4 bg-linear-to-r to-transparent p-4 @lg:p-5",
        tone === "danger"
          ? "from-tint-danger"
          : tone === "warning"
            ? "from-tint-warning"
            : "from-tint-info"
      )}>
      <div className="flex min-w-0 flex-1 basis-60 items-center gap-4">
        <span
          aria-hidden
          className={cn(
            "grid size-12 shrink-0 place-items-center rounded-panel bg-card ring-1 ring-surface",
            attention ? STATUS_STYLES[tone].text : "text-status-info-text"
          )}>
          {selectedModel ? (
            <ProviderIcon
              providerId={selectedProviderId}
              fallbackName={providerName}
              className="size-7"
            />
          ) : (
            <Bot className="size-6" />
          )}
        </span>
        <div className="min-w-0 space-y-1 wrap-anywhere">
          <h2 className="text-xs font-medium text-muted-foreground">
            {check.title}
          </h2>
          <p className="text-lg leading-tight font-semibold tracking-tight">
            {selectedModel || check.detail}
          </p>
          {selectedModel && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="text-muted-foreground">{providerName}</span>
              <span
                role={attention ? "status" : undefined}
                className={cn(
                  "inline-flex items-center gap-1.5",
                  STATUS_STYLES[tone].text
                )}>
                {attention ? (
                  <StatusIcon className="icon-sm shrink-0" />
                ) : (
                  <span className="size-1.5 shrink-0 rounded-full bg-current" />
                )}
                {check.detail}
              </span>
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {hasChatModels && (
          <ModelMenu
            tooltipTextContent={pickerLabel}
            trigger={
              <Button type="button" size="lg">
                {pickerLabel}
                <ChevronDown className="icon-sm" />
              </Button>
            }
          />
        )}
        {showDownload && (
          <Button
            type="button"
            size="lg"
            onClick={() => navigateTo("models", "model-download")}>
            {t("settings.model_management.download")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="lg"
          onClick={() => navigateTo("models", "provider-picker")}>
          <Server className="icon-sm" />
          {t("settings.status.actions.servers")}
        </Button>
      </div>
    </Card>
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
    : tone === "off"
      ? t("common.toggle.off")
      : check.detail
  const attention = needsAttention(tone)

  const detailId = useId()
  const Icon = CHECK_ICON[check.id]
  const style = STATUS_STYLES[tone === "off" ? "neutral" : tone]
  const AlertIcon = tone === "danger" ? CircleAlert : TriangleAlert

  return (
    <li
      className={cn(
        "relative flex items-center gap-3 px-4 py-3 transition-colors hover:bg-state-hover @lg:px-5",
        attention && style.bgSoft
      )}>
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-panel bg-surface-sunken",
          attention ? style.text : "text-muted-foreground"
        )}>
        <Icon className="icon-lg" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-semibold">
          <button
            type="button"
            className="text-left wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            aria-label={t("settings.status.actions.open_named", {
              name: check.title
            })}
            aria-describedby={detailId}
            onClick={() => navigateTo(check.tab, check.focusId)}>
            {check.title}
          </button>
        </h2>
        <p
          id={detailId}
          className={cn(
            "mt-0.5 text-sm wrap-anywhere",
            attention ? style.text : "text-muted-foreground"
          )}
          role={attention ? "status" : undefined}>
          {attention && <AlertIcon className="icon-sm mr-1 inline" />}
          {detail}
        </p>
      </div>
      {check.id === "web" && check.tone !== "off" && (
        <Button
          type="button"
          variant="outline"
          className="relative"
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
      {tone === "off" && (
        <span className="text-xs font-medium text-status-info-text">
          {t("settings.status.actions.turn_on")}
        </span>
      )}
      <ChevronRight className="icon-md shrink-0 text-muted-foreground" />
    </li>
  )
}

const DataDestinationsCard = ({ navigateTo }: { navigateTo: Navigate }) => {
  const { t } = useTranslation()
  const {
    offDevice,
    loading: destinationsLoading,
    connectorReadFailed,
    providerReadFailed
  } = useDataDestinations()
  const hosts = [...new Set(offDevice.map((item) => item.host))]
  const summary = providerReadFailed
    ? t("settings.privacy_spine.destinations.providers_read_failed")
    : connectorReadFailed
      ? t("settings.connectors.list_read_failed")
      : destinationsLoading
        ? t("settings.status.checking")
        : hosts.length === 0
          ? t("settings.status.data.none")
          : t("settings.status.data.some", { count: hosts.length })
  return (
    <Card className="min-w-0 gap-3 p-4 @lg:p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <ShieldCheck className="icon-md text-muted-foreground" />
        {t("settings.status.data.title")}
      </h2>
      <div className="space-y-1 text-sm text-muted-foreground">
        <p>{summary}</p>
        {!providerReadFailed &&
          !connectorReadFailed &&
          !destinationsLoading &&
          hosts.length > 0 && (
            <p className="font-mono text-xs wrap-anywhere text-foreground">
              {hosts.slice(0, 3).join(", ")}
              {hosts.length > 3 && " …"}
            </p>
          )}
      </div>
      <div className="mt-auto">
        <Button
          type="button"
          variant="link"
          className="h-auto p-0 text-left whitespace-normal text-status-info-text"
          onClick={() => navigateTo("privacy")}>
          {t("settings.status.data.action")} <ArrowRight className="icon-sm" />
        </Button>
      </div>
    </Card>
  )
}

export default function SettingsStatusPanel({
  navigateTo
}: {
  navigateTo: Navigate
}) {
  const { t } = useTranslation()
  const status = useStatusChecks()
  const { refresh } = useProviderModels()
  const webTest = useWebSearchTest()
  const chat = status.checks.find((check) => check.id === "chat")
  const features = status.checks.filter((check) => check.id !== "chat")
  const { changed, loading: changedLoading } = useChangedSettings()
  const webFailed =
    webTest.test.state === "done" && !webTest.test.result.ok ? 1 : 0
  const attentionCount = status.attention.length + webFailed
  const unverified = status.checks.some((check) => check.tone === "neutral")

  return (
    <section className="@container space-y-4">
      <div className="flex items-center justify-between gap-2">
        <output
          aria-live="polite"
          className={cn(
            "flex items-center gap-2 text-sm",
            attentionCount > 0
              ? "rounded-control bg-tint-warning px-3 py-2"
              : "text-muted-foreground"
          )}>
          {attentionCount > 0 ? (
            <TriangleAlert className="icon-md shrink-0 text-status-warning-text" />
          ) : status.checking ? (
            <Loader2 className="icon-md shrink-0 animate-spin text-muted-foreground" />
          ) : unverified ? (
            <CircleHelp className="icon-md shrink-0" />
          ) : (
            <CircleCheck className="icon-md shrink-0 text-status-success-text" />
          )}
          <span>
            {attentionCount > 0
              ? t("settings.status.summary.attention", {
                  count: attentionCount
                })
              : status.checking
                ? t("settings.status.checking")
                : unverified
                  ? t("settings.status.summary.unverified")
                  : t("settings.status.summary.ok")}
          </span>
        </output>
        <Button
          type="button"
          variant="ghost"
          className="text-muted-foreground"
          onClick={() => {
            refresh()
            status.retryConnectors()
          }}>
          <RefreshCw className="icon-sm" />
          <span className="@max-xs:sr-only">
            {t("settings.status.actions.check_again")}
          </span>
        </Button>
      </div>

      {chat && <ChatModelCard check={chat} navigateTo={navigateTo} />}
      <Card className="gap-0 p-0">
        <ul className="divide-y divide-border">
          {features.map((check) => (
            <StatusRow
              key={check.id}
              check={check}
              navigateTo={navigateTo}
              webTest={webTest}
            />
          ))}
        </ul>
      </Card>
      <div className="grid gap-4 @2xl:grid-cols-2">
        <DataDestinationsCard navigateTo={navigateTo} />
        <RecentChangesCard
          changedCount={changedLoading ? null : changed.length}
          onReview={() => navigateTo("all", undefined)}
        />
      </div>
    </section>
  )
}
