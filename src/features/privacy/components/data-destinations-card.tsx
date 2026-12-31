import { Bot, Globe, Plug, Send } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { SettingsCard, SettingsRow } from "@/components/settings"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import {
  type DataDestination,
  type DestinationKind,
  useDataDestinations
} from "../hooks/use-data-destinations"

const KIND_ICON = { provider: Bot, "web-search": Globe, connector: Plug }

const SCOPE_BADGE = {
  device: "secondary",
  network: "outline",
  internet: "outline"
} as const

/**
 * What leaves this computer, read from the current settings. Each row names
 * the address, what goes there and when, so the privacy promise is something
 * a person can check rather than a sentence they have to trust.
 */
export const DataDestinationsCard = ({
  onManage
}: {
  /** Opens the settings that control this kind of destination. */
  onManage?: (kind: DestinationKind) => void
}) => {
  const { t } = useTranslation()
  const {
    destinations,
    loading,
    turnOff,
    connectorReadFailed,
    retryConnectors,
    providerReadFailed,
    retryProviders
  } = useDataDestinations()
  const { toast } = useToast()
  const [busy, setBusy] = useState<string | null>(null)

  const stop = async (item: DataDestination) => {
    setBusy(item.id)
    try {
      await turnOff(item)
      toast({
        description: t("settings.privacy_spine.destinations.turned_off", {
          name: name(item)
        })
      })
    } catch {
      toast({
        variant: "destructive",
        description: t("settings.privacy_spine.destinations.turn_off_failed")
      })
    } finally {
      setBusy(null)
    }
  }
  const offDevice = destinations.filter((item) => item.scope !== "device")

  const name = (item: DataDestination) =>
    item.kind === "web-search" ? t(item.name) : item.name

  return (
    <SettingsCard
      focusId="privacy-destinations"
      icon={Send}
      title={t("settings.privacy_spine.destinations.title")}
      description={
        providerReadFailed
          ? t("settings.privacy_spine.destinations.providers_read_failed")
          : connectorReadFailed
            ? t("settings.connectors.list_read_failed")
            : loading
              ? t("settings.privacy_spine.inventory.loading")
              : offDevice.length === 0
                ? t("settings.privacy_spine.destinations.none")
                : t("settings.privacy_spine.destinations.description", {
                    count: offDevice.length
                  })
      }>
      {(providerReadFailed || connectorReadFailed) && (
        <div className="px-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (providerReadFailed) void retryProviders()
              if (connectorReadFailed) retryConnectors()
            }}>
            {t("settings.connectors.retry_list")}
          </Button>
        </div>
      )}
      <ul className="divide-y divide-border">
        {destinations.map((item) => {
          const Icon = KIND_ICON[item.kind]
          return (
            <li key={`${item.id}:${item.host}`}>
              <SettingsRow
                leading={
                  <Icon className="icon-md shrink-0 text-muted-foreground" />
                }
                label={
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="wrap-anywhere">{name(item)}</span>
                    {item.host && (
                      <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
                        {item.host}
                      </span>
                    )}
                  </span>
                }
                description={[
                  item.embedding !== "only" &&
                    t(`settings.privacy_spine.destinations.sends.${item.kind}`),
                  item.embedding &&
                    t("settings.privacy_spine.destinations.sends.embedding"),
                  item.opensResults &&
                    t("settings.web_search.read_pages.description")
                ]
                  .filter(Boolean)
                  .join(" ")}
                meta={
                  <Badge variant={SCOPE_BADGE[item.scope]}>
                    {t(
                      `settings.privacy_spine.destinations.scope.${item.scope}`
                    )}
                  </Badge>
                }
                control={
                  <div className="flex flex-wrap justify-end gap-2">
                    {item.kind !== "provider" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy === item.id}
                        aria-label={t(
                          "settings.privacy_spine.destinations.turn_off_named",
                          { name: name(item) }
                        )}
                        onClick={() => void stop(item)}>
                        {t("settings.privacy_spine.destinations.turn_off")}
                      </Button>
                    )}
                    {onManage && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={t(
                          "settings.privacy_spine.destinations.manage_named",
                          { name: name(item) }
                        )}
                        onClick={() => onManage(item.kind)}>
                        {t("settings.privacy_spine.destinations.manage")}
                      </Button>
                    )}
                  </div>
                }
              />
            </li>
          )
        })}
      </ul>
    </SettingsCard>
  )
}
