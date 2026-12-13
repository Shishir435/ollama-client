import { useTranslation } from "react-i18next"
import { SettingsRow, SettingsSwitch } from "@/components/settings"
import { ThemeToggle } from "@/components/theme-toggle"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"

export const ChatDisplaySettings = () => {
  const { t } = useTranslation()
  const [showSessionMetrics, setShowSessionMetrics] =
    useSessionMetricsPreference()

  return (
    <>
      <SettingsRow
        focusId="theme-mode"
        className="flex-row items-center"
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
    </>
  )
}
