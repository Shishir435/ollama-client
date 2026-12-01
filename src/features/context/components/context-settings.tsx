import {
  BookOpen,
  Globe,
  Plug,
  Scissors,
  ShieldCheck,
  Upload
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack, TwoColumnGrid } from "@/components/layout"
import { SettingsCard, SettingsSwitch } from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { ChatBackfillCard } from "@/features/chat/components/chat-backfill-card"
import { ConnectorsSettings } from "@/features/connectors/components/connectors-settings"
import { GroundingModeSettings } from "@/features/context/components/grounding-mode-settings"
import { PromptContextLimitsSettings } from "@/features/context/components/prompt-context-limits-settings"
import { FileUploadSettings } from "@/features/file-upload/components/file-upload-settings"
import {
  RAGSettings,
  TextSplittingSettings
} from "@/features/knowledge/components"
import { MemorySettings } from "@/features/memory/components/memory-settings"
import { WebSearchSettings } from "@/features/web-search/components/web-search-settings"
import { useSetting } from "@/hooks/use-setting"
import { SETTINGS } from "@/lib/storage/settings"

const AutoScreenshotSettings = () => {
  const { t } = useTranslation()
  const [autoScreenshotOnVision, setAutoScreenshotOnVision] = useSetting(
    SETTINGS.AUTO_SCREENSHOT_ON_VISION
  )

  return (
    <SettingsSwitch
      id="auto-screenshot-on-vision"
      label={t("chat.input.auto_screenshot")}
      checked={autoScreenshotOnVision}
      onCheckedChange={setAutoScreenshotOnVision}
    />
  )
}

/**
 * Context tab: conversation context, prompt budget, grounding, web search,
 * retrieval, and file/chunking controls.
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

      <SettingsLevelGate settingId="grounded-only-mode">
        <SettingsCard
          icon={ShieldCheck}
          title={t("settings.context.sections.grounding")}
          description={t("settings.context.sections.grounding_description")}>
          <div className="grid gap-4">
            <GroundingModeSettings />
            <AutoScreenshotSettings />
          </div>
        </SettingsCard>
      </SettingsLevelGate>

      <TwoColumnGrid>
        <SettingsLevelGate settingId="web-search-enabled">
          <SettingsCard
            icon={Globe}
            title={t("settings.web_search.title")}
            description={t("settings.web_search.description")}>
            <WebSearchSettings />
          </SettingsCard>
        </SettingsLevelGate>
        <SettingsLevelGate settingId="rag-enabled">
          <SettingsCard
            icon={BookOpen}
            title={t("model.embedding_config.rag_settings_title")}
            description={t("model.embedding_config.rag_settings_description")}>
            <RAGSettings />
          </SettingsCard>
        </SettingsLevelGate>
      </TwoColumnGrid>

      <SettingsLevelGate settingId="connectors">
        <SettingsCard
          icon={Plug}
          focusId="connectors"
          title={t("settings.connectors.title")}
          description={t("settings.connectors.description")}
          badge={t("agent.experimental_badge")}>
          <ConnectorsSettings />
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
