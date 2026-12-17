import { lazy, Suspense } from "react"
import { useTranslation } from "react-i18next"
import { LanguageSelector } from "@/components/language-selector"
import { SectionStack } from "@/components/layout"
import {
  AdvancedSection,
  PresetPicker,
  SettingsRowSurface
} from "@/components/settings"
import { ChatDisplaySettings } from "@/features/chat/components/chat-display-settings"
import { SpeechSettings } from "@/features/chat/components/speech-settings"
import { getSettingsEntrySectionId } from "@/features/settings/settings-registry"
import { SettingsDisclosurePreference } from "@/options/components/settings-disclosure-preference"
import { ShortcutsSettings } from "@/options/components/shortcuts-settings"

const PromptTemplateManager = lazy(() =>
  import("@/features/prompt/components/prompt-template-manager").then(
    (module) => ({ default: module.PromptTemplateManager })
  )
)

export default function GeneralSettingsTab({
  activeFocusId
}: {
  activeFocusId: string | null
}) {
  const { t } = useTranslation()
  const targetSection = getSettingsEntrySectionId(activeFocusId)

  return (
    <SectionStack>
      <section
        aria-label={t("settings.chat_display.title")}
        className="divide-y divide-border">
        <SettingsRowSurface>
          <LanguageSelector />
          <ChatDisplaySettings />
          <SettingsDisclosurePreference />
        </SettingsRowSurface>
      </section>
      <PresetPicker />
      {/* The prompt library is the user's own content, so it is never hidden. */}
      <Suspense fallback={null}>
        <PromptTemplateManager />
      </Suspense>
      <AdvancedSection
        title={t("settings.more_section.title")}
        forceOpen={targetSection === "voices" || targetSection === "shortcuts"}>
        <SectionStack>
          <SpeechSettings />
          <ShortcutsSettings />
        </SectionStack>
      </AdvancedSection>
    </SectionStack>
  )
}
