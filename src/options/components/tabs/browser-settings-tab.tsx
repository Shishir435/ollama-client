import { ChevronRight, Shield } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { ContentExtractionSettings } from "@/features/model/components/content-extraction-settings"
import type { SettingsTab } from "@/features/settings/settings-registry"

export default function BrowserSettingsTab({
  activeFocusId,
  navigateTo
}: {
  activeFocusId: string | null
  navigateTo: (tab: SettingsTab, focusId: string) => void
}) {
  const { t } = useTranslation()
  return (
    <SectionStack>
      <ContentExtractionSettings activeFocusId={activeFocusId} />
      <Button
        variant="ghost"
        className="w-full justify-start gap-2 text-muted-foreground"
        onClick={() => navigateTo("privacy", "permissions-host")}>
        <Shield className="icon-sm" />
        {t("settings.permissions.host.title")}
        <ChevronRight className="ml-auto icon-sm" />
      </Button>
    </SectionStack>
  )
}
