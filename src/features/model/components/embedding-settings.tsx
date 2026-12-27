import { AlertTriangle, Brain, RefreshCw } from "lucide-react"
import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import {
  AdvancedSection,
  SettingsCard,
  StatusAlert
} from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { FeedbackSettings } from "@/features/knowledge/components/feedback-settings"
import { useEmbeddingRebuildWorkflow } from "@/features/model/hooks/use-embedding-rebuild-workflow"
import { useEmbeddingSettingsState } from "@/features/model/hooks/use-embedding-settings-state"
import { DEFAULT_EMBEDDING_MODEL } from "@/lib/constants"
import { useNativeEmbeddings } from "../hooks/use-native-embeddings"
import { EmbeddingGenerationConfig } from "./embedding-config/embedding-generation-config"
import { EmbeddingHealthAlert } from "./embedding-config/embedding-health-alert"
import { EmbeddingModelSelector } from "./embedding-config/embedding-model-selector"
import { EmbeddingRebuildDialogs } from "./embedding-config/embedding-rebuild-dialogs"
import { EmbeddingStorageSettings } from "./embedding-config/embedding-storage-settings"
import { EmbeddingTestGeneration } from "./embedding-config/embedding-test-generation"
import { EmbeddingTestSearch } from "./embedding-config/embedding-test-search"
import { NativeEmbeddingSection } from "./native-embedding-section"

/**
 * Composition root for the embeddings settings screen. The health and rebuild
 * notices sit above the collapsible group: a rebuild the user is owed must not
 * be hidden behind a chevron that starts closed.
 */
export const EmbeddingSettings = ({
  forceOpen = false
}: {
  /** Expand the group when a deep link targets something inside it. */
  forceOpen?: boolean
}) => {
  // Preserve the existing manual memoization boundary during the toolchain migration.
  "use no memo"

  const { t } = useTranslation()
  const native = useNativeEmbeddings()
  const settings = useEmbeddingSettingsState()
  const { updateConfig } = settings
  const rebuild = useEmbeddingRebuildWorkflow({
    memoryEnabled: settings.memoryEnabled,
    applyModelChange: settings.applyModelChange,
    commitModelChange: settings.commitModelChange
  })

  const handleToggleShowAdvanced = useCallback(
    (checked: boolean) =>
      updateConfig({ showAdvancedEmbeddingModels: checked }),
    [updateConfig]
  )

  return (
    <SectionStack>
      <EmbeddingHealthAlert
        stats={rebuild.dimensionStats}
        memoryEnabled={settings.memoryEnabled}
        isRebuilding={rebuild.isRebuilding}
        rebuildProgress={rebuild.progress}
        onRebuildRequest={() => rebuild.setConfirmRebuildOpen(true)}
      />
      {rebuild.error && (
        <StatusAlert
          variant="destructive"
          icon={AlertTriangle}
          title={t("settings.context.embedding_health.error")}
          description={rebuild.error}
        />
      )}
      {rebuild.failedFiles > 0 && (
        <StatusAlert
          variant="warning"
          icon={AlertTriangle}
          title={t("settings.context.embedding_health.files_failed", {
            count: rebuild.failedFiles
          })}
          description={t(
            "settings.context.embedding_health.files_failed_description"
          )}
        />
      )}
      {rebuild.complete && (
        <StatusAlert
          variant="success"
          icon={RefreshCw}
          title={t("settings.context.embedding_health.success")}
        />
      )}
      <AdvancedSection
        title={t("settings.embeddings.group_title")}
        forceOpen={forceOpen}
        summary={t("settings.embeddings.group_summary")}>
        <SectionStack>
          <SettingsCard
            icon={Brain}
            title={t("settings.embeddings.title")}
            description={t("settings.embeddings.description")}
            contentClassName="divide-y divide-border *:py-6 *:first:pt-0 *:last:pb-0">
            {native.state && (
              <NativeEmbeddingSection native={native}>
                <SettingsLevelGate settingId="embeddings-model-select">
                  <EmbeddingModelSelector
                    selectedModel={settings.selectedModel}
                    config={settings.config}
                    embeddingModels={settings.embeddingModels}
                    hasAdvancedModels={settings.hasAdvancedModels}
                    isRebuilding={
                      rebuild.isRebuilding ||
                      native.state.migration === "building"
                    }
                    showRebuildNotice={rebuild.isRebuilding}
                    rebuildProgress={rebuild.progress}
                    modelsLoaded={!settings.isLoading}
                    suggest={
                      native.state.mode === "bundled" &&
                      settings.selectedModel === DEFAULT_EMBEDDING_MODEL
                    }
                    onModelPulled={() => void settings.refresh()}
                    onModelSelected={
                      native.state.mode === "bundled"
                        ? (model, providerId) =>
                            settings.applyModelChange(
                              model,
                              providerId,
                              "shared-model"
                            )
                        : rebuild.requestModelChange
                    }
                    onToggleShowAdvanced={handleToggleShowAdvanced}
                  />
                </SettingsLevelGate>
              </NativeEmbeddingSection>
            )}
            <SettingsLevelGate settingId="embeddings-test-generation">
              <EmbeddingTestGeneration
                modelExists={
                  native.state?.mode === "bundled" || settings.modelExists
                }
              />
            </SettingsLevelGate>
            <SettingsLevelGate settingId="embeddings-test-search">
              <EmbeddingTestSearch
                modelExists={
                  native.state?.mode === "bundled" || settings.modelExists
                }
              />
            </SettingsLevelGate>
            <SettingsLevelGate settingId="embeddings-batch-size">
              <EmbeddingGenerationConfig
                config={settings.config}
                updateConfig={settings.updateConfig}
              />
            </SettingsLevelGate>
            <EmbeddingStorageSettings
              config={settings.config}
              updateConfig={settings.updateConfig}
              isRebuilding={rebuild.isRebuilding}
              onStoreChanged={rebuild.refreshDimensionStats}
            />
          </SettingsCard>
          <SettingsLevelGate settingId="embeddings-feedback-enabled">
            <FeedbackSettings />
          </SettingsLevelGate>
        </SectionStack>
      </AdvancedSection>
      <EmbeddingRebuildDialogs
        confirmRebuildOpen={rebuild.confirmRebuildOpen}
        onConfirmRebuildOpenChange={rebuild.setConfirmRebuildOpen}
        onConfirmRebuild={rebuild.rebuild}
        modelChangeOpen={rebuild.modelChangeOpen}
        onModelChangeOpenChange={rebuild.setModelChangeOpen}
        onSwitchOnly={rebuild.switchModel}
        onSwitchAndRebuild={rebuild.switchModelAndRebuild}
      />
    </SectionStack>
  )
}
