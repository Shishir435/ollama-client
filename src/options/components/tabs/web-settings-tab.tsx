import { Globe } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { WebSearchSettings } from "@/features/web-search/components/web-search-settings"

export default function WebSettingsTab() {
  const { t } = useTranslation()
  return (
    <SectionStack>
      <SettingsCard
        icon={Globe}
        title={t("settings.web_search.title")}
        description={t("settings.web_search.description")}>
        <WebSearchSettings />
      </SettingsCard>
    </SectionStack>
  )
}
