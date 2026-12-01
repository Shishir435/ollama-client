import { Settings } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
  CommittedNumberField,
  SectionResetButton,
  SettingsFormField,
  SettingsSection,
  SettingsSwitch
} from "@/components/settings"
import type { EmbeddingConfig } from "@/lib/constants"

export interface EmbeddingLimitsConfigProps {
  config: EmbeddingConfig
  updateConfig: (updates: Partial<EmbeddingConfig>) => void
}

export const EmbeddingLimitsConfig = ({
  config,
  updateConfig
}: EmbeddingLimitsConfigProps) => {
  const { t } = useTranslation()

  return (
    <SettingsSection
      icon={Settings}
      title={t("model.embedding_config.limits_title")}
      description={t("model.embedding_config.limits_description")}>
      <div className="space-y-4">
        <SettingsFormField
          htmlFor="maxEmbeddingsPerFile"
          focusId="max-embeddings-per-file"
          label={t("model.embedding_config.max_embeddings_label")}
          description={t("model.embedding_config.max_embeddings_description")}>
          <CommittedNumberField
            id="maxEmbeddingsPerFile"
            min={0}
            max={1000000}
            value={config.maxEmbeddingsPerFile}
            onCommit={(value) => updateConfig({ maxEmbeddingsPerFile: value })}
          />
        </SettingsFormField>

        <SettingsFormField
          htmlFor="maxStorageSize"
          focusId="max-storage-size"
          label={t("model.embedding_config.max_storage_label")}
          description={t("model.embedding_config.max_storage_description")}>
          <CommittedNumberField
            id="maxStorageSize"
            min={0}
            max={1000000}
            value={config.maxStorageSize}
            onCommit={(value) => updateConfig({ maxStorageSize: value })}
          />
        </SettingsFormField>

        <SettingsSwitch
          id="auto-cleanup"
          label={t("model.embedding_config.auto_cleanup_label")}
          description={t("model.embedding_config.auto_cleanup_description")}
          checked={config.autoCleanup}
          onCheckedChange={(checked) => updateConfig({ autoCleanup: checked })}
        />

        {config.autoCleanup && (
          <SettingsFormField
            htmlFor="cleanupDaysOld"
            focusId="cleanup-days-old"
            label={t("model.embedding_config.cleanup_age_label")}
            description={t("model.embedding_config.cleanup_age_description")}>
            <CommittedNumberField
              id="cleanupDaysOld"
              min={1}
              max={3650}
              value={config.cleanupDaysOld}
              onCommit={(value) => updateConfig({ cleanupDaysOld: value })}
            />
          </SettingsFormField>
        )}

        <div className="flex justify-end">
          <SectionResetButton sectionId="embedding-limits" />
        </div>
      </div>
    </SettingsSection>
  )
}
