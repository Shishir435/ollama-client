import { useTranslation } from "react-i18next"
import { FormGrid } from "@/components/layout"
import {
  CommittedNumberField,
  SectionResetButton,
  SettingsCard,
  SettingsFormField,
  SettingsSwitch
} from "@/components/settings"
import { useSetting } from "@/hooks/use-setting"
import { SETTINGS } from "@/lib/storage/settings"

const MIN_LIMIT = 2000
const MAX_LIMIT = 120000

export const PromptContextLimitsSettings = () => {
  const { t } = useTranslation()
  const [maxTabContextChars, setMaxTabContextChars] = useSetting(
    SETTINGS.MAX_TAB_CONTEXT_CHARS
  )
  const [maxRagContextChars, setMaxRagContextChars] = useSetting(
    SETTINGS.MAX_RAG_CONTEXT_CHARS
  )
  const [maxToolResultChars, setMaxToolResultChars] = useSetting(
    SETTINGS.MAX_TOOL_RESULT_CHARS
  )
  const [autoRefreshTabContext, setAutoRefreshTabContext] = useSetting(
    SETTINGS.AUTO_REFRESH_TAB_CONTEXT
  )

  return (
    <SettingsCard
      title={t("settings.prompt_context_limits.title")}
      description={t("settings.prompt_context_limits.description")}>
      <FormGrid>
        <SettingsFormField
          htmlFor="max-tab-context-chars"
          focusId="max-tab-context-chars"
          label={t("settings.prompt_context_limits.max_tab_context_chars")}>
          <CommittedNumberField
            id="max-tab-context-chars"
            min={MIN_LIMIT}
            max={MAX_LIMIT}
            step={500}
            value={maxTabContextChars}
            onCommit={setMaxTabContextChars}
          />
        </SettingsFormField>

        <SettingsFormField
          htmlFor="max-rag-context-chars"
          focusId="max-rag-context-chars"
          label={t("settings.prompt_context_limits.max_rag_context_chars")}>
          <CommittedNumberField
            id="max-rag-context-chars"
            min={MIN_LIMIT}
            max={MAX_LIMIT}
            step={500}
            value={maxRagContextChars}
            onCommit={setMaxRagContextChars}
          />
        </SettingsFormField>

        <div
          data-settings-focus="true"
          data-settings-focus-id="max-tool-result-chars"
          className="rounded-control">
          <SettingsFormField
            htmlFor="max-tool-result-chars"
            label={t("settings.prompt_context_limits.max_tool_result_chars")}
            description={t(
              "settings.prompt_context_limits.max_tool_result_chars_hint"
            )}>
            <CommittedNumberField
              id="max-tool-result-chars"
              min={MIN_LIMIT}
              max={MAX_LIMIT}
              step={500}
              value={maxToolResultChars}
              onCommit={setMaxToolResultChars}
            />
          </SettingsFormField>
        </div>
      </FormGrid>

      <SettingsSwitch
        id="auto-refresh-tab-context"
        className="mt-4"
        label={t("settings.prompt_context_limits.auto_refresh_label")}
        description={t(
          "settings.prompt_context_limits.auto_refresh_description"
        )}
        checked={autoRefreshTabContext}
        onCheckedChange={setAutoRefreshTabContext}
      />

      <div className="mt-4 flex justify-end">
        <SectionResetButton sectionId="prompt-budget" />
      </div>
    </SettingsCard>
  )
}
