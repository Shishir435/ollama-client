import { SlidersHorizontal } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SettingsCard, SettingsSwitch } from "@/components/settings"
import { useSetting } from "@/hooks/use-setting"
import { SETTINGS } from "@/lib/storage/settings"

/** The one place to stop folding: General, for people who want it all. */
export const SettingsDisclosurePreference = () => {
  const { t } = useTranslation()
  const [level, setLevel] = useSetting(SETTINGS.SETTINGS_LEVEL)

  return (
    <SettingsCard
      icon={SlidersHorizontal}
      title={t("settings.disclosure.card_title")}
      description={t("settings.disclosure.card_description")}>
      <SettingsSwitch
        id="settings-disclosure-level"
        label={t("settings.disclosure.switch_label")}
        description={t("settings.disclosure.description")}
        checked={level !== "basic"}
        onCheckedChange={(checked) => {
          setLevel(checked ? "advanced" : "basic")
        }}
      />
    </SettingsCard>
  )
}
