import { Zap } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
  CommittedNumberField,
  SettingsFormField,
  SettingsSection,
  SettingsSwitch
} from "@/components/settings"
import type { EmbeddingConfig } from "@/lib/constants"

export interface EmbeddingGenerationConfigProps {
  config: EmbeddingConfig
  updateConfig: (updates: Partial<EmbeddingConfig>) => void
}

export const EmbeddingGenerationConfig = ({
  config,
  updateConfig
}: EmbeddingGenerationConfigProps) => {
  const { t } = useTranslation()

  return (
    <SettingsSection
      icon={Zap}
      title={t("model.embedding_config.embedding_gen_title")}
      description={t("model.embedding_config.embedding_gen_description")}>
      <div className="space-y-4">
        <SettingsFormField
          htmlFor="batchSize"
          focusId="embeddings-batch-size"
          label={t("model.embedding_config.batch_size_label")}
          description={t("model.embedding_config.batch_size_description")}>
          <CommittedNumberField
            id="batchSize"
            min={1}
            max={20}
            value={config.batchSize}
            onCommit={(value) => updateConfig({ batchSize: value })}
          />
        </SettingsFormField>

        <SettingsSwitch
          id="embeddings-enable-caching"
          label={t("model.embedding_config.enable_caching_label")}
          description={t("model.embedding_config.enable_caching_description")}
          checked={config.enableCaching}
          onCheckedChange={(checked) =>
            updateConfig({ enableCaching: checked })
          }
        />
      </div>
    </SettingsSection>
  )
}
