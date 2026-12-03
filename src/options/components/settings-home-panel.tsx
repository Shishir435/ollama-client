import { Bot, ChevronDown, DatabaseBackup, Layers3 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack, TwoColumnGrid } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ModelMenu } from "@/features/model/components/model-menu"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { isEmbeddingModel } from "@/features/model/lib/model-utils"
import type { SettingsTab } from "@/features/settings/settings-registry"
import { isChatModel } from "@/lib/onboarding/chat-models"
import { getProviderDisplayName } from "@/lib/providers/registry"
import { ProviderId } from "@/lib/providers/types"
import { PRIVACY_SECTION_IDS } from "./tabs/privacy-section-ids"

export default function SettingsHomePanel({
  navigateTo
}: {
  navigateTo: (tab: SettingsTab, focusId?: string) => void
}) {
  const { t } = useTranslation()
  const {
    models,
    selectedModel,
    selectedModelRef,
    selectedProviderId,
    selectedProviderKnown,
    providerCatalogs,
    providersKnown,
    isLoading,
    error
  } = useProviderModels()
  const selectedCatalog = providerCatalogs[selectedProviderId]
  const matchingModels = models.filter((model) => model.name === selectedModel)
  const selectedRow = matchingModels.find(
    (model) => (model.providerId ?? ProviderId.OLLAMA) === selectedProviderId
  )
  const hasChatModels = models.some(
    (model) =>
      isChatModel(model) &&
      !isEmbeddingModel(model.name, model.details?.families ?? [])
  )
  const isConfigured =
    Boolean(selectedModel) &&
    selectedProviderKnown &&
    (selectedModelRef !== null || matchingModels.length === 1)
  const providerName =
    selectedCatalog?.providerName ??
    selectedRow?.providerName ??
    getProviderDisplayName(selectedProviderId)
  const ollamaCatalog = providerCatalogs[ProviderId.OLLAMA]?.state
  const isChecking = isLoading && !hasChatModels
  const showDownload =
    !isChecking &&
    !hasChatModels &&
    ollamaCatalog?.status === "listed" &&
    !ollamaCatalog.failureCode
  const showModelPicker = hasChatModels || isConfigured
  const setupMessage = isChecking
    ? "model.provider_status.checking"
    : hasChatModels
      ? "model.provider_status.no_model"
      : error || !providersKnown
        ? "model.provider_status.error"
        : "model.provider_status.empty"
  const pickerLabel = t(
    isConfigured ? "settings.home.change_model" : "settings.home.choose_model"
  )

  return (
    <SectionStack>
      <Card>
        <CardHeader>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Bot className="icon-lg shrink-0 text-muted-foreground" />
            {t("settings.home.chat_model")}
          </h2>
        </CardHeader>
        <CardContent className="space-y-4">
          <div aria-live="polite">
            {isConfigured ? (
              <>
                <CardTitle className="wrap-anywhere">{selectedModel}</CardTitle>
                <p className="mt-1 wrap-anywhere text-sm text-muted-foreground">
                  {providerName}
                </p>
                {!isChecking && !selectedRow && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t("model.provider_status.unverified", {
                      provider: providerName,
                      model: selectedModel
                    })}
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t(setupMessage)}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {showModelPicker && (
              <ModelMenu
                tooltipTextContent={pickerLabel}
                trigger={
                  <Button type="button">
                    {pickerLabel}
                    <ChevronDown className="icon-sm" />
                  </Button>
                }
              />
            )}
            {showDownload && (
              <Button
                type="button"
                variant={isConfigured ? "outline" : "default"}
                onClick={() => navigateTo("models", "model-download")}>
                {t("settings.model_management.download")}
              </Button>
            )}
            <Button
              type="button"
              variant={
                showModelPicker || isChecking || showDownload
                  ? "outline"
                  : "default"
              }
              onClick={() => navigateTo("models", "provider-picker")}>
              {t(
                showModelPicker || isChecking || error
                  ? "settings.home.provider_settings"
                  : "settings.home.set_up_provider"
              )}
            </Button>
          </div>
        </CardContent>
      </Card>
      <TwoColumnGrid>
        <SettingsCard
          icon={Layers3}
          title={t("settings.home.chat_context")}
          description={t("settings.home.chat_context_description")}>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigateTo("knowledge")}>
            {t("settings.home.manage_context")}
          </Button>
        </SettingsCard>
        <SettingsCard
          icon={DatabaseBackup}
          title={t("settings.privacy_tab.backup")}
          description={t("settings.privacy_tab.backup_description")}>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigateTo("privacy", PRIVACY_SECTION_IDS.backup)}>
            {t("settings.home.chat_backup")}
          </Button>
        </SettingsCard>
      </TwoColumnGrid>
    </SectionStack>
  )
}
