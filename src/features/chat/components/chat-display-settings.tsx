import { MessageSquare } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
  SettingsCard,
  SettingsRow,
  SettingsSwitch
} from "@/components/settings"
import { ThemeToggle } from "@/components/theme-toggle"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"

export const ChatDisplaySettings = () => {
  const { t } = useTranslation()
  const [showSessionMetrics, setShowSessionMetrics] =
    useSessionMetricsPreference()

  return (
    <SettingsCard icon={MessageSquare} title={t("settings.chat_display.title")}>
      <SettingsRow
        focusId="theme-mode"
        label={t("settings.reset.modules.theme.title")}
        control={<ThemeToggle />}
      />
      <SettingsSwitch
        id="show-session-metrics"
        label={t("settings.chat_display.session_metrics_label")}
        description={t("settings.chat_display.session_metrics_description")}
        checked={showSessionMetrics}
        onCheckedChange={setShowSessionMetrics}
      />
    </SettingsCard>
  )
}
