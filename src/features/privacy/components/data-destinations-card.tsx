import { Bot, Globe, Plug, Send } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SettingsCard, SettingsRow } from "@/components/settings"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
  const { destinations, loading } = useDataDestinations()
  const offDevice = destinations.filter((item) => item.scope !== "device")

  const name = (item: DataDestination) =>
    item.kind === "web-search" ? t(item.name) : item.name

  return (
    <SettingsCard
      focusId="privacy-destinations"
      icon={Send}
      title={t("settings.privacy_spine.destinations.title")}
      description={
        loading
          ? t("settings.privacy_spine.inventory.loading")
          : offDevice.length === 0
            ? t("settings.privacy_spine.destinations.none")
            : t("settings.privacy_spine.destinations.description", {
                count: offDevice.length
              })
      }>
      <ul className="divide-y divide-border">
        {destinations.map((item) => {
          const Icon = KIND_ICON[item.kind]
          return (
            <li key={item.id}>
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
                description={t(
                  `settings.privacy_spine.destinations.sends.${item.kind}`
                )}
                meta={
                  <Badge variant={SCOPE_BADGE[item.scope]}>
                    {t(
                      `settings.privacy_spine.destinations.scope.${item.scope}`
                    )}
                  </Badge>
                }
                control={
                  onManage ? (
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
                  ) : undefined
                }
              />
            </li>
          )
        })}
      </ul>
    </SettingsCard>
  )
}
