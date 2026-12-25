import { useTranslation } from "react-i18next"
import { FieldStack } from "@/components/layout"
import {
  CommittedNumberField,
  SettingsFormField,
  SettingsSwitch
} from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { useSetting } from "@/hooks/use-setting"
import {
  DEFAULT_FILE_UPLOAD_CONFIG,
  DEFAULT_MAX_IMAGE_SIZE_MB
} from "@/lib/constants"
import { SETTINGS } from "@/lib/storage/settings"

const BYTES_PER_MB = 1024 * 1024
const MIN_FILE_MB = 1
const MAX_FILE_MB = 500
const MIN_IMAGE_MB = 1
const MAX_IMAGE_MB = 100

export const FileUploadSettings = () => {
  const { t } = useTranslation()
  const [config, setConfig] = useSetting(SETTINGS.FILE_UPLOAD_CONFIG)

  const [maxImageSizeMb, setMaxImageSizeMb] = useSetting(
    SETTINGS.MAX_IMAGE_SIZE_MB
  )

  const currentFileMb =
    (config?.maxFileSize ?? DEFAULT_FILE_UPLOAD_CONFIG.maxFileSize) /
    BYTES_PER_MB

  return (
    <FieldStack>
      <SettingsLevelGate settingId="max-file-size-mb">
        <SettingsFormField
          htmlFor="max-file-size"
          focusId="max-file-size-mb"
          label={t("file_upload.settings.max_file_size_label")}
          description={t("file_upload.settings.max_file_size_description")}>
          <CommittedNumberField
            id="max-file-size"
            integer={false}
            min={MIN_FILE_MB}
            max={MAX_FILE_MB}
            unit="MB"
            value={currentFileMb}
            onCommit={(mb) =>
              setConfig((prev) => ({
                ...(prev ?? DEFAULT_FILE_UPLOAD_CONFIG),
                maxFileSize: mb * BYTES_PER_MB
              }))
            }
            className="max-w-48"
          />
        </SettingsFormField>
      </SettingsLevelGate>

      <SettingsLevelGate settingId="auto-embed-files">
        <SettingsSwitch
          id="auto-embed-files"
          label={t("file_upload.settings.auto_embed_label")}
          description={t("file_upload.settings.auto_embed_description")}
          checked={
            config?.autoEmbedFiles ?? DEFAULT_FILE_UPLOAD_CONFIG.autoEmbedFiles
          }
          onCheckedChange={(autoEmbedFiles) =>
            setConfig((prev) => ({
              ...(prev ?? DEFAULT_FILE_UPLOAD_CONFIG),
              autoEmbedFiles
            }))
          }
        />
      </SettingsLevelGate>

      <SettingsLevelGate settingId="max-image-size-mb">
        <SettingsFormField
          htmlFor="max-image-size"
          focusId="max-image-size-mb"
          label={t("file_upload.settings.max_image_size_label")}
          description={t("file_upload.settings.max_image_size_description")}>
          <CommittedNumberField
            id="max-image-size"
            integer={false}
            min={MIN_IMAGE_MB}
            max={MAX_IMAGE_MB}
            unit="MB"
            value={maxImageSizeMb || DEFAULT_MAX_IMAGE_SIZE_MB}
            onCommit={setMaxImageSizeMb}
            className="max-w-48"
          />
        </SettingsFormField>
      </SettingsLevelGate>
    </FieldStack>
  )
}
