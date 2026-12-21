import { Trans, useTranslation } from "react-i18next"
import { SettingsRow } from "@/components/settings"
import { SettingsHelp } from "@/components/settings/settings-help"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { useSetting } from "@/hooks/use-setting"
import { LANGUAGES } from "@/i18n/languages"
import { EXTERNAL_URLS } from "@/lib/constants"
import { SETTINGS } from "@/lib/storage/settings"

export const LanguageSelector = () => {
  const { t, i18n } = useTranslation()
  const [, setStoredLanguage] = useSetting(SETTINGS.LANGUAGE)
  const label = t("common.language.select_label")

  return (
    <SettingsRow
      label={label}
      focusId="language-select"
      htmlFor="language-select"
      className="flex-row items-center"
      meta={
        <SettingsHelp title={label}>
          <p>
            <Trans
              i18nKey="common.language.help_text"
              components={[
                <a
                  key="github-link"
                  href={EXTERNAL_URLS.I18N_DISCUSSION_GITHUB}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline hover:text-primary">
                  GitHub
                </a>
              ]}
            />
          </p>
        </SettingsHelp>
      }
      control={
        <Select
          value={i18n.language}
          onValueChange={(value) => {
            if (value === null) return
            void i18n.changeLanguage(value)
            setStoredLanguage(value)
          }}>
          <SelectTrigger id="language-select" variant="ghost">
            <SelectValue>
              {() =>
                LANGUAGES.find((lang) => lang.value === i18n.language)
                  ?.nativeLabel ?? i18n.language
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {LANGUAGES.map((lang) => (
              <SelectItem key={lang.value} value={lang.value}>
                {lang.label === lang.nativeLabel
                  ? lang.label
                  : `${lang.label} (${lang.nativeLabel})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
