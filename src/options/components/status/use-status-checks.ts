import type { PublicConnector } from "@ollama-client/contracts/connector-rpc"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { loadConnectors } from "@/features/connectors/hooks/connector-commands"
import {
  type HealthTone,
  useConnectionHealth
} from "@/features/model/hooks/use-connection-health"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import type { SettingsTab } from "@/features/settings/settings-registry"
import { useWebSearchConfig } from "@/features/web-search/stores/web-search-config-store"
import { useSetting } from "@/hooks/use-setting"
import { DEFAULT_EXCLUDE_URLS } from "@/lib/constants"
import { getProviderDisplayName } from "@/lib/providers/registry"
import {
  EXCLUDE_URL_PATTERNS_SETTING,
  TAB_ACCESS_SETTING
} from "@/lib/storage/content-policy-settings"
import { SETTINGS } from "@/lib/storage/settings"
import { getWebSearchBackend } from "@/lib/tools/web-search"

/** `off` is a feature the user has not turned on, which is not a problem. */
export type StatusTone = HealthTone | "off"

export type StatusCheckId =
  | "chat"
  | "files"
  | "pages"
  | "web"
  | "tools"
  | "agent"

export interface StatusCheck {
  id: StatusCheckId
  tone: StatusTone
  title: string
  detail: string
  /** Where the settings for this check live. */
  tab: SettingsTab
  focusId?: string
}

export const needsAttention = (tone: StatusTone) =>
  tone === "danger" || tone === "warning"

const CONNECTOR_FAILURES = new Set<PublicConnector["status"]>([
  "unreachable",
  "unauthorized",
  "not_mcp",
  "unsupported_version",
  "timeout",
  "server_error"
])

const useConnectorList = () => {
  const [connectors, setConnectors] = useState<PublicConnector[] | null>(null)
  useEffect(() => {
    let active = true
    loadConnectors()
      .then((list) => {
        if (active) setConnectors(list)
      })
      .catch(() => {
        if (active) setConnectors([])
      })
    return () => {
      active = false
    }
  }, [])
  return connectors
}

/**
 * One line per thing a message can pass through, in the order it does: the
 * model, the user's files, the page, the web, tools, the agent. Each line is
 * read from the same state the feature itself uses — the chat health check,
 * the embedding status, the stored switches — so Status can never report a
 * feature healthy that the side panel reports broken.
 */
export const useStatusChecks = ({
  agentAvailable
}: {
  agentAvailable: boolean
}) => {
  const { t } = useTranslation()
  const health = useConnectionHealth()
  const { selectedModel, selectedProviderId, providerCatalogs } =
    useProviderModels()
  const providerName =
    providerCatalogs?.[selectedProviderId]?.providerName ??
    getProviderDisplayName(selectedProviderId)
  const [tabAccess] = useSetting(TAB_ACCESS_SETTING)
  const [excluded] = useSetting(EXCLUDE_URL_PATTERNS_SETTING)
  const [agentEnabled] = useSetting(SETTINGS.AGENT_ENABLED)
  const { config: webSearch } = useWebSearchConfig()
  const connectors = useConnectorList()

  const userExcluded = (excluded ?? []).filter(
    (pattern) => !DEFAULT_EXCLUDE_URLS.includes(pattern)
  ).length

  const enabledConnectors = (connectors ?? []).filter((item) => item.enabled)
  const failing = enabledConnectors.filter((item) =>
    CONNECTOR_FAILURES.has(item.status)
  )
  const toolCount = enabledConnectors.reduce(
    (sum, item) => sum + item.tools.filter((tool) => tool.enabled).length,
    0
  )
  const searchBackend = getWebSearchBackend(webSearch.provider)

  const checks: StatusCheck[] = [
    {
      id: "chat",
      tone: health.providerTone,
      title: t("settings.status.checks.chat"),
      detail: selectedModel
        ? t("settings.status.chat.detail", {
            model: selectedModel,
            provider: providerName,
            status: health.providerLabel
          })
        : health.providerLabel,
      tab: "models",
      focusId: "provider-picker"
    },
    {
      id: "files",
      tone: health.embeddingTone,
      title: t("settings.status.checks.files"),
      detail: health.embeddingText,
      tab: "knowledge"
    },
    {
      id: "pages",
      tone: tabAccess ? "success" : "off",
      title: t("settings.status.checks.pages"),
      detail: tabAccess
        ? userExcluded > 0
          ? t("settings.status.pages.on_excluded", { count: userExcluded })
          : t("settings.status.pages.on")
        : t("settings.status.pages.off"),
      tab: "privacy",
      focusId: "browser-tab-access"
    },
    {
      id: "web",
      tone: webSearch.enabled ? "success" : "off",
      title: t("settings.status.checks.web"),
      detail: webSearch.enabled
        ? t("settings.status.web.on", {
            provider: searchBackend ? t(searchBackend.labelKey) : ""
          })
        : t("settings.status.web.off"),
      tab: "web"
    },
    {
      id: "tools",
      tone:
        connectors === null
          ? "neutral"
          : failing.length > 0
            ? "warning"
            : enabledConnectors.length > 0
              ? "success"
              : "off",
      title: t("settings.status.checks.tools"),
      detail:
        connectors === null
          ? t("settings.status.checking")
          : failing.length > 0
            ? t("settings.status.tools.failing", {
                name: failing[0]?.name ?? "",
                reason: t(`settings.connectors.status.${failing[0]?.status}`)
              })
            : enabledConnectors.length > 0
              ? t("settings.status.tools.on", {
                  count: enabledConnectors.length,
                  tools: toolCount
                })
              : t("settings.status.tools.off"),
      tab: "tools"
    },
    ...(agentAvailable
      ? [
          {
            id: "agent" as const,
            tone: agentEnabled ? ("success" as const) : ("off" as const),
            title: t("settings.status.checks.agent"),
            detail: agentEnabled
              ? t("settings.status.agent.on")
              : t("settings.status.agent.off"),
            tab: "agent" as const
          }
        ]
      : [])
  ]

  return {
    checks,
    health,
    attention: checks.filter((check) => needsAttention(check.tone))
  }
}
