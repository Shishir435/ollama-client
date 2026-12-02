import { useTranslation } from "react-i18next"
import {
  CommittedNumberField,
  SettingsCard,
  SettingsFormField
} from "@/components/settings"
import { useSetting } from "@/hooks/use-setting"
import {
  DEFAULT_MAX_RESTORE_SESSIONS,
  MAX_MAX_RESTORE_SESSIONS,
  MIN_MAX_RESTORE_SESSIONS
} from "@/lib/constants/config"
import { SETTINGS } from "@/lib/storage/settings"

/**
 * Configures how many tabs the `restore_session` tool may reopen in one call —
 * bounds how many tabs a single model action can spawn.
 */
export const RestoreSessionsLimitSettings = () => {
  const { t } = useTranslation()
  const [maxRestore, setMaxRestore] = useSetting(SETTINGS.MAX_RESTORE_SESSIONS)

  return (
    <SettingsCard
      title={t("settings.restore_sessions.title")}
      description={t("settings.restore_sessions.description")}>
      <SettingsFormField
        htmlFor="max-restore-sessions"
        focusId="max-restore-sessions"
        label={t("settings.restore_sessions.max_label")}
        description={t("settings.restore_sessions.max_hint")}>
        <CommittedNumberField
          id="max-restore-sessions"
          min={MIN_MAX_RESTORE_SESSIONS}
          max={MAX_MAX_RESTORE_SESSIONS}
          value={maxRestore ?? DEFAULT_MAX_RESTORE_SESSIONS}
          onCommit={setMaxRestore}
        />
      </SettingsFormField>
    </SettingsCard>
  )
}
