import { useTranslation } from "react-i18next"
import { SettingsSwitch } from "@/components/settings"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"

export const ChatDisplaySettings = () => {
  const { t } = useTranslation()
  const [showSessionMetrics, setShowSessionMetrics] =
    useSessionMetricsPreference()

  return (
    <SettingsSwitch
      id="show-session-metrics"
      label={t("settings.chat_display.session_metrics_label")}
      description={t("settings.chat_display.session_metrics_description")}
      checked={showSessionMetrics}
      onCheckedChange={setShowSessionMetrics}
    />
  )
}
