import { BookOpen, Scissors, Upload } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack, TwoColumnGrid } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { ChatBackfillCard } from "@/features/chat/components/chat-backfill-card"
import { PromptContextLimitsSettings } from "@/features/context/components/prompt-context-limits-settings"
import { FileUploadSettings } from "@/features/file-upload/components/file-upload-settings"
import {
  RAGSettings,
  TextSplittingSettings
} from "@/features/knowledge/components"
import { MemorySettings } from "@/features/memory/components/memory-settings"

/**
 * Files & memory: conversation context, prompt budget, retrieval,
 * and file/chunking controls. Web search and connectors have pages of their own.
 *
 * Vector-store/embedding-store controls (storage stats, database maintenance,
 * embedding limits, index rebuild, and the embedding-health alert) live on the
 * Embeddings tab — see `embedding-settings.tsx`. They were relocated there so
 * every embedding/vector-DB concern sits on one screen and the app's most
 * destructive actions are not buried under retrieval tuning.
 */
export const ContextSettings = () => {
  const { t } = useTranslation()

  return (
    <SectionStack>
      <TwoColumnGrid>
        <MemorySettings />
        <SettingsLevelGate settingId="backfill-embeddings">
          <ChatBackfillCard />
        </SettingsLevelGate>
      </TwoColumnGrid>

      <SettingsLevelGate settingId="max-tab-context-chars">
        <PromptContextLimitsSettings />
      </SettingsLevelGate>

      <SettingsLevelGate settingId="rag-enabled">
        <SettingsCard
          icon={BookOpen}
          title={t("model.embedding_config.rag_settings_title")}
          description={t("model.embedding_config.rag_settings_description")}>
          <RAGSettings />
        </SettingsCard>
      </SettingsLevelGate>

      <TwoColumnGrid>
        <SettingsLevelGate settingId="max-file-size-mb">
          <SettingsCard
            icon={Upload}
            title={t("settings.context.file_upload.title")}
            description={t("settings.context.file_upload.description")}>
            <FileUploadSettings />
          </SettingsCard>
        </SettingsLevelGate>

        <SettingsLevelGate settingId="chunk-size">
          <SettingsCard
            icon={Scissors}
            title={t("model.embedding_config.chunking_title")}
            description={t("model.embedding_config.chunking_description")}>
            <TextSplittingSettings />
          </SettingsCard>
        </SettingsLevelGate>
      </TwoColumnGrid>
    </SectionStack>
  )
}
