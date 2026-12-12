import { Rocket } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { SocialHandles } from "@/components/social-handles"
import { Button } from "@/components/ui/button"
import { DiagnosticsSettings } from "@/features/diagnostics/components/diagnostics-settings"
import { useToast } from "@/hooks/use-toast"
import { resumeOnboarding } from "@/lib/onboarding/state"
import { Guides } from "@/options/components/guides"

/**
 * Skipping guided setup is not permanent: this reopens it in the side panel,
 * at the provider choice.
 */
const ResumeSetup = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const resume = async () => {
    try {
      await resumeOnboarding()
      toast({ title: t("onboarding.resume.started") })
    } catch {
      toast({
        variant: "destructive",
        title: t("onboarding.resume.failed")
      })
    }
  }
  return (
    <SettingsCard
      icon={Rocket}
      focusId="guides-card"
      title={t("guides.title")}
      description={t("onboarding.resume.description")}>
      <Button variant="outline" size="sm" onClick={() => void resume()}>
        {t("welcome.status.resume_setup")}
      </Button>
      <Guides group="setup" />
    </SettingsCard>
  )
}

export default function HelpSettingsTab() {
  const { t } = useTranslation()
  return (
    <SectionStack>
      <ResumeSetup />
      <DiagnosticsSettings>
        <Guides group="support" />
      </DiagnosticsSettings>
      <SettingsCard title={t("guides.support.title")}>
        <Guides group="project" />
        <SocialHandles />
      </SettingsCard>
    </SectionStack>
  )
}
