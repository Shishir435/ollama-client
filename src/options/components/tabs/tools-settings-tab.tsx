import { Plug } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { ConnectorsSettings } from "@/features/connectors/components/connectors-settings"

export default function ToolsSettingsTab() {
  const { t } = useTranslation()
  return (
    <SectionStack>
      <SettingsCard
        icon={Plug}
        focusId="connectors"
        title={t("settings.connectors.title")}
        description={t("settings.connectors.description")}
        badge={t("settings.experimental_badge")}>
        <ConnectorsSettings />
      </SettingsCard>
    </SectionStack>
  )
}
