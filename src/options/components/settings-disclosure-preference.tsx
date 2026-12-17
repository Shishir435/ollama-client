import { useTranslation } from "react-i18next"
import { SettingsSwitch } from "@/components/settings"
import { useSetting } from "@/hooks/use-setting"
import { SETTINGS } from "@/lib/storage/settings"

/** The one place to stop folding: General, for people who want it all. */
export const SettingsDisclosurePreference = () => {
  const { t } = useTranslation()
  const [level, setLevel] = useSetting(SETTINGS.SETTINGS_LEVEL)

  return (
    <SettingsSwitch
      id="settings-disclosure-level"
      label={t("settings.disclosure.switch_label")}
      description={t("settings.disclosure.card_description")}
      checked={level !== "basic"}
      onCheckedChange={(checked) => {
        setLevel(checked ? "advanced" : "basic")
      }}
    />
  )
}
