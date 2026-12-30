import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleOff,
  CircleX,
  Plus
} from "lucide-react"
import { type ReactNode, useState } from "react"
import { useTranslation } from "react-i18next"
import { ProviderIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { MiniBadge } from "@/components/ui/mini-badge"
import type { ProviderHealthMap } from "@/features/model/hooks/use-provider-health"
import { useProviderIcons } from "@/features/model/hooks/use-provider-icons"
import { cn } from "@/lib/class-names"
import { DEFAULT_PROVIDER_ID } from "@/lib/constants"
import { resolveProviderBrand } from "@/lib/providers/provider-brand"
import { isCustomProviderId, type ProviderConfig } from "@/lib/providers/types"

/**
 * Status glyph: a distinct shape per state, so the state is not carried by
 * color alone. The first rule that matches wins.
 */
const statusGlyphRules = [
  {
    test: (enabled: boolean) => !enabled,
    Icon: CircleOff,
    cls: "text-muted-foreground"
  },
  {
    test: (_enabled: boolean, hasFailed: boolean | undefined) => hasFailed,
    Icon: CircleX,
    cls: "text-status-danger-text"
  },
  {
    test: (
      _enabled: boolean,
      _hasFailed: boolean | undefined,
      isConnected: boolean | undefined
    ) => isConnected,
    Icon: CircleCheck,
    cls: "text-status-success-text"
  }
] as const

const getStatusGlyph = (
  enabled: boolean,
  hasFailed: boolean | undefined,
  isConnected: boolean | undefined
) =>
  statusGlyphRules.find((r) => r.test(enabled, hasFailed, isConnected)) ?? {
    Icon: CircleAlert,
    cls: "text-status-warning-text"
  }

/** So few turned-off providers are listed, so a new user sees what there is. */
const MAX_OFF_SHOWN = 3

export interface ProviderListProps {
  providers: Array<Omit<ProviderConfig, "apiKey">>
  selectedId: string
  expanded: boolean
  dirty: boolean
  children: ReactNode
  providerHealth: ProviderHealthMap
  manualTestStatus: { success: boolean; message: string } | null
  onSelect: (id: string) => void
  onAdd: () => void
}

export const ProviderList = ({
  providers,
  selectedId,
  expanded,
  dirty,
  children,
  providerHealth,
  manualTestStatus,
  onSelect,
  onAdd
}: ProviderListProps) => {
  const { t } = useTranslation()
  const providerIcons = useProviderIcons()
  const [showOff, setShowOff] = useState(false)
  /** The one being edited stays, also when it was just turned off. */
  const canHide = (provider: (typeof providers)[number]) =>
    !provider.enabled && !(provider.id === selectedId && (expanded || dirty))
  const offCount = providers.filter(canHide).length
  const folds = offCount > MAX_OFF_SHOWN
  const shown =
    folds && !showOff
      ? providers.filter((provider) => !canHide(provider))
      : providers

  /** Move focus without opening an editor or leaving an unsaved draft. */
  const moveFocus = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    currentId: string
  ) => {
    const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]
    if (!keys.includes(event.key)) return
    const ids = shown.map((provider) => String(provider.id))
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1
    const nextId =
      ids[(ids.indexOf(currentId) + delta + ids.length) % ids.length]
    if (!nextId) return
    event.preventDefault()
    document.getElementById(`provider-row-${nextId}`)?.focus()
  }

  return (
    <section aria-label={t("settings.tabs.providers")}>
      <div className="divide-y divide-border border-y">
        {shown.map((provider) => {
          const isSelected = selectedId === provider.id
          const open = isSelected && expanded
          const panelId = `provider-panel-${provider.id}`
          const autoHealth = providerHealth[provider.id]
          const manual = isSelected ? manualTestStatus : null

          const status =
            manual || (autoHealth ? { success: autoHealth.success } : null)

          // Only a manual test contacts a provider that has no model catalog.
          const manualModelsOnly =
            !manual && autoHealth?.modelListSupported === false

          const isConnected = !manualModelsOnly && status?.success === true
          const hasFailed = !manualModelsOnly && status?.success === false
          const statusLabelKey = !provider.enabled
            ? "settings.providers.status_off"
            : hasFailed
              ? "settings.providers.connection_failed"
              : isConnected
                ? "settings.providers.connected"
                : manualModelsOnly
                  ? "settings.providers.manual_models"
                  : "settings.providers.not_tested"

          // A stored endpoint's health cannot vouch for its unsaved replacement.
          const untestedDraft = isSelected && dirty && !manual
          const statusGlyph = untestedDraft
            ? { Icon: CircleAlert, cls: "text-status-warning-text" }
            : getStatusGlyph(provider.enabled, hasFailed, isConnected)
          const StatusGlyph = statusGlyph.Icon
          const statusLabel = untestedDraft
            ? t("settings.providers.unsaved")
            : t(statusLabelKey)

          return (
            <div key={provider.id}>
              <Button
                type="button"
                variant="ghost"
                id={`provider-row-${provider.id}`}
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => {
                  /** Folding hides Save and Discard, so a draft keeps its row open. */
                  if (open && dirty) return
                  onSelect(provider.id)
                }}
                onKeyDown={(event) => moveFocus(event, provider.id)}
                className="h-auto min-h-11 w-full justify-start gap-2 px-2 py-2 text-sm">
                <ProviderIcon
                  providerId={String(provider.id)}
                  brand={resolveProviderBrand({
                    id: String(provider.id),
                    baseUrl: provider.baseUrl,
                    name: provider.name,
                    serviceProfile: provider.serviceProfile
                  })}
                  fallbackName={provider.name}
                  iconUrl={providerIcons[String(provider.id)]}
                  className="icon-sm shrink-0 text-muted-foreground"
                />

                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <span
                    className="min-w-0 truncate font-medium"
                    title={provider.name}>
                    {provider.name}
                  </span>

                  {provider.id === DEFAULT_PROVIDER_ID && (
                    <MiniBadge
                      className="hidden sm:inline"
                      text={t("settings.providers.default")}
                    />
                  )}

                  {isCustomProviderId(String(provider.id)) && (
                    <MiniBadge
                      className="hidden sm:inline"
                      text={t("settings.providers.add.custom_badge")}
                    />
                  )}
                </span>
                <span className="ml-auto flex min-w-0 max-w-[45%] items-center justify-end gap-1.5 text-xs font-normal text-muted-foreground">
                  <StatusGlyph
                    aria-hidden
                    className={cn("icon-xs shrink-0", statusGlyph.cls)}
                  />
                  <span className="truncate" title={statusLabel}>
                    {statusLabel}
                  </span>
                </span>
                <ChevronDown
                  aria-hidden
                  className={cn(
                    "icon-sm text-muted-foreground",
                    open && "rotate-180"
                  )}
                />
              </Button>
              <section
                id={panelId}
                hidden={!open}
                aria-labelledby={`provider-row-${provider.id}`}>
                {/* Keep partially typed model IDs when folding this provider. */}
                {isSelected && children}
              </section>
            </div>
          )
        })}
        {folds && (
          <Button
            type="button"
            variant="ghost"
            aria-expanded={showOff}
            onClick={() => setShowOff(!showOff)}
            className="h-auto min-h-11 w-full justify-start gap-2 px-2 py-2 text-sm font-normal text-muted-foreground">
            <CircleOff aria-hidden className="icon-sm shrink-0" />
            <span className="flex-1 truncate text-start">
              {showOff
                ? t("settings.providers.hide_off")
                : t("settings.providers.show_off", { count: offCount })}
            </span>
            <ChevronDown
              aria-hidden
              className={cn("icon-sm", showOff && "rotate-180")}
            />
          </Button>
        )}
      </div>

      <Button
        type="button"
        variant="ghost"
        onClick={onAdd}
        data-settings-focus="true"
        data-settings-focus-id="provider-add"
        className="mt-1 h-9 justify-start gap-2 px-2 text-muted-foreground hover:text-foreground">
        <span className="flex items-center gap-2">
          <Plus className="icon-sm" />
          <span className="font-medium">
            {t("settings.providers.add.button")}
          </span>
        </span>
      </Button>
    </section>
  )
}
