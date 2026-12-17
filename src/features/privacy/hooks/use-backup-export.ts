import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { useToast } from "@/hooks/use-toast"
import { getDisplayErrorMessage } from "@/lib/error-display"
import { formatBackupFilenameTimestamp } from "@/lib/format-utils"
import { logger } from "@/lib/logger"

/**
 * Download recoverable data even if part failed. Only a complete export
 * counts as success in flows that can overwrite or erase the original.
 */
export const useBackupExport = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [exporting, setExporting] = useState(false)

  const exportBackup = useCallback(async (): Promise<boolean> => {
    setExporting(true)
    try {
      const { backupService } = await import("@/lib/backup-service")
      const { blob, missing } = await backupService.exportAll()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      try {
        anchor.href = url
        anchor.download = `ollama-client-backup-${missing.length ? "partial-" : ""}${formatBackupFilenameTimestamp()}.zip`
        document.body.appendChild(anchor)
        anchor.click()
      } finally {
        anchor.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      if (missing.length) {
        toast({
          title: t("settings.migration.export.incomplete"),
          description: missing
            .map((key) => t(`settings.migration.import_result.labels.${key}`))
            .join(", "),
          variant: "destructive"
        })
        return false
      }
      toast({ title: t("settings.migration.export.success_title") })
      return true
    } catch (error: unknown) {
      toast({
        title: t("settings.migration.export.error_title"),
        description: getDisplayErrorMessage(
          error,
          t("settings.migration.unknown_error")
        ),
        variant: "destructive"
      })
      logger.error("Backup export failed", "useBackupExport", { error })
      return false
    } finally {
      setExporting(false)
    }
  }, [t, toast])

  return { exporting, exportBackup }
}
