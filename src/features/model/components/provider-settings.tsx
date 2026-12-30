import {
  CheckCircle2,
  Loader2,
  Trash2,
  TriangleAlert,
  XCircle,
  Zap
} from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { StatusCallout } from "@/components/feedback"
import { FieldStack, InlineActions, SectionStack } from "@/components/layout"
import {
  AdvancedSection,
  SettingsRow,
  SettingsSwitch
} from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { AddProviderDialog } from "@/features/model/components/add-provider-dialog"
import { BrowserBuiltInCard } from "@/features/model/components/browser-built-in-card"
import { OllamaInstallLink } from "@/features/model/components/ollama-install-link"
import { OllamaOriginsCommand } from "@/features/model/components/ollama-origins-command"
import { ProviderConnectionFields } from "@/features/model/components/provider-connection-fields"
import { ProviderCustomModels } from "@/features/model/components/provider-custom-models"
import { ProviderList } from "@/features/model/components/provider-list"
import { ProviderSaveBar } from "@/features/model/components/provider-save-bar"
import { useProviderSettingsState } from "@/features/model/hooks/use-provider-settings-state"
import {
  CATALOG_REFRESH_CHOICES_MS,
  normalizeCatalogRefreshMs
} from "@/features/model/lib/catalog-refresh"
import { useReportUnsavedChanges } from "@/features/settings/stores/unsaved-changes-store"
import { OllamaSearchKey } from "@/features/web-search/components/ollama-search-key"
import { useSetting } from "@/hooks/use-setting"
import { ProviderId } from "@/lib/providers/types"
import { SETTINGS } from "@/lib/storage/settings"
import { OllamaRemoteHostCommand } from "./ollama-remote-host-command"

/** Settings that live in the collapsed "Advanced" group below the config. */
const ADVANCED_PROVIDER_SETTINGS = new Set([
  "provider-icon-lookup",
  "provider-catalog-refresh"
])

export interface ProviderSettingsRoute {
  focusId?: string
  providerId?: string
}

export const ProviderSettings = ({
  route,
  onOpenWebSearch
}: {
  route: ProviderSettingsRoute
  onOpenWebSearch: () => void
}) => {
  const { t } = useTranslation()
  const {
    providers,
    loading,
    selectedId,
    setSelectedId,
    activeConfig,
    cspCompatibilityHint,
    apiKeyField,
    isCustomProvider,
    isRemoteEndpoint,
    isLocalNetworkEndpoint,
    testingConnection,
    connectionStatus,
    connectionFixCommand,
    connectionInstallLink,
    connectionRemoteHost,
    hasUnsavedChanges,
    saveStatus,
    discardChanges,
    providerHealth,
    handleTestConnection,
    handleSave,
    updateConfig,
    setCustomModels,
    setProviderEnabled,
    addProvider,
    removeProvider
  } = useProviderSettingsState()
  // A new search or history entry can reopen a field without remounting its draft.
  const activeFocusId = route.focusId ?? null
  const [disclosure, setDisclosure] = useState<{
    route: typeof route
    open: boolean
  } | null>(null)
  const expanded =
    disclosure?.route === route
      ? disclosure.open
      : Boolean(
          route.providerId ||
          (activeFocusId?.startsWith("provider-") &&
            activeFocusId !== "provider-picker" &&
            activeFocusId !== "provider-add" &&
            !ADVANCED_PROVIDER_SETTINGS.has(activeFocusId))
        )
  const setExpanded = (open: boolean) => setDisclosure({ route, open })
  const [addOpen, setAddOpen] = useState(false)
  const [iconLookup, setIconLookup] = useSetting(
    SETTINGS.PROVIDER_FAVICON_LOOKUP
  )
  const [catalogRefreshMs, setCatalogRefreshMs] = useSetting(
    SETTINGS.PROVIDER_CATALOG_REFRESH_MS
  )
  useReportUnsavedChanges("providers", hasUnsavedChanges)
  /** What the user asked for while a draft was still unsaved. */
  const [pendingNavigation, setPendingNavigation] = useState<
    { kind: "select"; id: string } | { kind: "add" } | null
  >(null)
  const [pendingRemoval, setPendingRemoval] = useState<{
    id: string
    name: string
  } | null>(null)

  const requestSelect = (id: string) => {
    if (id === selectedId) {
      setExpanded(!expanded)
    } else if (hasUnsavedChanges) {
      setPendingNavigation({ kind: "select", id })
    } else {
      setExpanded(true)
      setSelectedId(id)
    }
  }

  const requestAdd = () => {
    if (hasUnsavedChanges) setPendingNavigation({ kind: "add" })
    else setAddOpen(true)
  }

  const continueNavigation = () => {
    if (pendingNavigation?.kind === "select") {
      setExpanded(true)
      setSelectedId(pendingNavigation.id, true)
    } else if (pendingNavigation?.kind === "add") {
      setAddOpen(true)
    }
    setPendingNavigation(null)
  }

  if (loading) {
    return (
      <div aria-busy="true" className="flex justify-center p-8">
        <Loader2 className="animate-spin icon-xl" />
      </div>
    )
  }

  return (
    <SectionStack>
      <BrowserBuiltInCard />
      <div data-settings-focus-id="provider-picker" tabIndex={-1}>
        <ProviderList
          expanded={expanded}
          dirty={hasUnsavedChanges}
          providers={providers}
          selectedId={selectedId}
          providerHealth={providerHealth}
          manualTestStatus={connectionStatus}
          onSelect={requestSelect}
          onAdd={requestAdd}>
          {activeConfig && (
            <div className="space-y-3 px-2 py-3">
              <InlineActions>
                <div
                  className="mr-auto flex items-center gap-2"
                  data-settings-focus="true"
                  data-settings-focus-id="provider-enabled">
                  <Label
                    htmlFor="enabled-switch"
                    className="text-sm font-medium">
                    {activeConfig.enabled
                      ? t("settings.providers.enabled")
                      : t("settings.providers.disabled")}
                  </Label>
                  <Switch
                    id="enabled-switch"
                    checked={activeConfig.enabled}
                    onCheckedChange={setProviderEnabled}
                  />
                </div>

                <Button
                  data-settings-focus="true"
                  data-settings-focus-id="provider-test-connection"
                  variant="outline"
                  size="sm"
                  onClick={handleTestConnection}
                  disabled={testingConnection}>
                  {testingConnection ? (
                    <Loader2 className="icon-md mr-2 animate-spin" />
                  ) : (
                    <Zap className="icon-md mr-2" />
                  )}
                  {t("settings.providers.test")}
                </Button>

                {isCustomProvider && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-status-danger-text hover:text-status-danger-text"
                    onClick={() =>
                      setPendingRemoval({
                        id: String(activeConfig.id),
                        name: activeConfig.name
                      })
                    }>
                    <Trash2 className="icon-md mr-2" />
                    {t("settings.providers.add.remove")}
                  </Button>
                )}
              </InlineActions>

              {/* Connection Status Banner */}
              {connectionStatus && (
                <StatusCallout
                  role={connectionStatus.success ? "status" : "alert"}
                  variant={
                    !connectionStatus.success
                      ? "danger"
                      : connectionStatus.tone === "warning"
                        ? "warning"
                        : "success"
                  }
                  icon={
                    !connectionStatus.success
                      ? XCircle
                      : connectionStatus.tone === "warning"
                        ? TriangleAlert
                        : CheckCircle2
                  }
                  title={
                    connectionStatus.title ??
                    (connectionStatus.success
                      ? t("onboarding.outcome.ready_title")
                      : t("onboarding.outcome.failed_title"))
                  }
                  description={
                    connectionFixCommand ||
                    connectionInstallLink ||
                    connectionRemoteHost ? (
                      <div className="space-y-2">
                        <p>{connectionStatus.message}</p>
                        {connectionFixCommand && <OllamaOriginsCommand />}
                        {connectionInstallLink && <OllamaInstallLink />}
                        {connectionRemoteHost && <OllamaRemoteHostCommand />}
                      </div>
                    ) : (
                      connectionStatus.message
                    )
                  }
                />
              )}

              <FieldStack>
                <ProviderConnectionFields
                  activeConfig={activeConfig}
                  cspCompatibilityHint={cspCompatibilityHint}
                  apiKeyField={apiKeyField}
                  isRemoteEndpoint={isRemoteEndpoint}
                  isLocalNetworkEndpoint={isLocalNetworkEndpoint}
                  updateConfig={updateConfig}
                />

                {activeConfig.id === ProviderId.OLLAMA ? (
                  <OllamaSearchKey onOpenWebSearch={onOpenWebSearch} />
                ) : (
                  <ProviderCustomModels
                    activeConfig={activeConfig}
                    onChange={setCustomModels}
                  />
                )}
              </FieldStack>

              <ProviderSaveBar
                dirty={hasUnsavedChanges}
                status={saveStatus}
                onSave={() => void handleSave(activeConfig)}
                onDiscard={discardChanges}
              />
            </div>
          )}
        </ProviderList>
      </div>

      <AddProviderDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdd={async (input) => {
          const added = await addProvider(input)
          if (added) setExpanded(true)
          return added
        }}
      />

      <AdvancedSection
        title={t("settings.providers.advanced.title")}
        summary={t("settings.providers.advanced.summary")}
        forceOpen={
          activeFocusId !== null &&
          ADVANCED_PROVIDER_SETTINGS.has(activeFocusId)
        }>
        <SectionStack>
          <SettingsLevelGate settingId="provider-icon-lookup">
            <SettingsSwitch
              id="provider-icon-lookup"
              label={t("settings.providers.icon_lookup.label")}
              description={t("settings.providers.icon_lookup.description")}
              checked={iconLookup}
              onCheckedChange={setIconLookup}
            />
          </SettingsLevelGate>

          <SettingsRow
            focusId="provider-catalog-refresh"
            htmlFor="provider-catalog-refresh"
            label={t("settings.providers.catalog_refresh.label")}
            description={t("settings.providers.catalog_refresh.description")}
            control={
              <Select
                /**
                 * The same normalization the queries poll on, so a value synced
                 * from another device cannot leave the trigger blank or disagree
                 * with the interval actually in force.
                 */
                value={String(normalizeCatalogRefreshMs(catalogRefreshMs))}
                onValueChange={(next) => {
                  if (next !== null) {
                    setCatalogRefreshMs(normalizeCatalogRefreshMs(Number(next)))
                  }
                }}>
                <SelectTrigger id="provider-catalog-refresh" className="w-48">
                  <SelectValue>
                    {() =>
                      t(
                        `settings.providers.catalog_refresh.options.${normalizeCatalogRefreshMs(catalogRefreshMs)}`
                      )
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {CATALOG_REFRESH_CHOICES_MS.map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {t(
                        `settings.providers.catalog_refresh.options.${option}`
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        </SectionStack>
      </AdvancedSection>

      <AlertDialog
        open={pendingNavigation !== null}
        onOpenChange={(open) => {
          if (!open) setPendingNavigation(null)
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.providers.unsaved_prompt.title", {
                name: activeConfig?.name ?? ""
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.providers.unsaved_prompt.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("settings.providers.unsaved_prompt.stay")}
            </AlertDialogCancel>
            <Button
              variant="outline"
              onClick={() => {
                discardChanges()
                continueNavigation()
              }}>
              {t("settings.providers.discard")}
            </Button>
            <AlertDialogAction
              onClick={async () => {
                if (activeConfig && (await handleSave(activeConfig))) {
                  continueNavigation()
                }
              }}>
              {t("settings.providers.unsaved_prompt.save_and_continue")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {pendingRemoval && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingRemoval(null)
          }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("settings.providers.add.remove_confirm_title", {
                  name: pendingRemoval.name
                })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("settings.providers.add.remove_confirm_description")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={async () => {
                  if (await removeProvider(pendingRemoval.id)) {
                    setPendingRemoval(null)
                  }
                }}>
                {t("settings.providers.add.remove")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </SectionStack>
  )
}
