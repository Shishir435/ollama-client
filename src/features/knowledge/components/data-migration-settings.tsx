import {
  CheckCircle,
  Download,
  HardDriveDownload,
  Loader2,
  Upload,
  XCircle
} from "lucide-react"
import { useCallback, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  ConfirmActionDialog,
  SettingsCard,
  SettingsFormField
} from "@/components/settings"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ChatImportDialog } from "@/features/privacy/components/chat-import-dialog"
import { useBackupExport } from "@/features/privacy/hooks/use-backup-export"
import { useChatImport } from "@/features/privacy/hooks/use-chat-import"
import { useConfirmAction } from "@/hooks/use-confirm-action"
import { scheduleReloadWithReopen } from "@/lib/app-reset"
import type { ImportResult } from "@/lib/backup-service"
import { getDisplayErrorMessage } from "@/lib/error-display"
import { isAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"

export const DataMigrationSettings = () => {
  const { t } = useTranslation()
  const { exporting: isExporting, exportBackup } = useBackupExport()
  const [isRestoring, setIsRestoring] = useState(false)

  const importConfirmDialog = useConfirmAction()
  const resultDialog = useConfirmAction()
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const { openDialog: openRestoreConfirm } = importConfirmDialog
  const confirmRestore = useCallback(
    (file: File) => {
      setSelectedFile(file)
      openRestoreConfirm()
    },
    [openRestoreConfirm]
  )
  const chatImport = useChatImport(confirmRestore)
  const isImporting = isRestoring || chatImport.state.step !== "idle"

  const handleExport = () => {
    if (!isExporting && !isImporting) void exportBackup()
  }

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) void chatImport.open(file)
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  const confirmImport = async () => {
    if (!selectedFile || isExporting || isImporting) return

    importConfirmDialog.closeDialog()
    setIsRestoring(true)

    try {
      const { backupService } = await import("@/lib/backup-service")
      const result = await backupService.importAll(selectedFile)
      setImportResult(result)
      resultDialog.openDialog()
    } catch (error: unknown) {
      logger.error("Import failed", "DataMigrationSettings", { error })
      setImportResult({
        syncStorage: {
          ok: false,
          error:
            isAppError(error) && error.messageKey
              ? t(error.messageKey)
              : getDisplayErrorMessage(
                  error,
                  t("settings.migration.unknown_error")
                )
        },
        localStorage: {
          ok: false,
          error: t("settings.migration.import_result.status.aborted")
        },
        database: {
          ok: false,
          error: t("settings.migration.import_result.status.aborted")
        },
        dexie: {
          vectorDb: {
            ok: false,
            error: t("settings.migration.import_result.status.aborted")
          },
          knowledgeDb: {
            ok: false,
            error: t("settings.migration.import_result.status.aborted")
          }
        },
        skippedStorageKeys: []
      })
      resultDialog.openDialog()
    } finally {
      setIsRestoring(false)
      setSelectedFile(null)
    }
  }

  const restoredAnything = importResult
    ? [
        importResult.syncStorage,
        importResult.localStorage,
        importResult.database,
        importResult.dexie.vectorDb,
        importResult.dexie.knowledgeDb
      ].some((section) => section.ok)
    : false

  const closeResultDialogAndReload = () => {
    resultDialog.closeDialog()
    /** Auto-reload when any section was restored; other failures are non-fatal. */
    if (restoredAnything) {
      /**
       * Restart the whole extension: service worker and every page. The
       * import bumped the SQLite import generation, so any context that
       * keeps running with the old generation (background worker, an open
       * sidepanel) has all of its chat saves silently skipped by the
       * stale-writer guard. A page-level reload fan-out cannot guarantee
       * delivery — runtime.reload() can. The background reopens this options
       * page after the restart so the reload does not look like a crash.
       */
      scheduleReloadWithReopen(window.location.href).catch(() => {
        window.location.reload()
      })
    }
  }

  const reloadRequired = restoredAnything

  return (
    <SettingsCard
      icon={HardDriveDownload}
      title={t("settings.migration.title")}>
      <div className="space-y-4">
        <SettingsFormField
          focusId="data-migration-export"
          label={t("settings.migration.export.label")}
          description={t("settings.migration.export.description")}>
          <Button
            onClick={handleExport}
            disabled={isExporting || isImporting}
            className="w-full sm:w-auto">
            {isExporting ? (
              <Loader2 className="mr-2 icon-md animate-spin" />
            ) : (
              <Download className="mr-2 icon-md" />
            )}
            {t("settings.migration.export.button")}
          </Button>
        </SettingsFormField>

        <SettingsFormField
          focusId="data-migration-import"
          label={t("settings.migration.import.label")}
          description={t("settings.migration.import.description")}>
          <Button
            onClick={() => fileInputRef.current?.click()}
            disabled={isImporting || isExporting}
            variant="secondary"
            className="w-full sm:w-auto">
            {isImporting ? (
              <Loader2 className="mr-2 icon-md animate-spin" />
            ) : (
              <Upload className="mr-2 icon-md" />
            )}
            {t("settings.migration.import.button")}
          </Button>
          <input
            type="file"
            ref={fileInputRef}
            className="hidden"
            accept=".zip,.json,application/zip,application/json"
            onChange={onFileChange}
          />
        </SettingsFormField>
      </div>

      {chatImport.state.step !== "idle" && (
        <ChatImportDialog
          state={chatImport.state}
          onStart={(memory) => void chatImport.start(memory)}
          onCancel={chatImport.cancel}
        />
      )}

      <ConfirmActionDialog
        open={importConfirmDialog.open}
        onOpenChange={importConfirmDialog.onOpenChange}
        title={t("settings.migration.import_confirm.title")}
        description={
          <span className="flex flex-col items-start gap-2">
            <span>
              {t("settings.migration.import_confirm.file_description", {
                name: selectedFile?.name ?? ""
              })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isExporting || isImporting}
              onClick={handleExport}>
              <Download className="mr-2 icon-xs" />
              {t("settings.migration.import_confirm.export_first")}
            </Button>
          </span>
        }
        destructive
        busy={isImporting}
        confirmLabel={t("settings.migration.import_confirm.confirm")}
        confirmDisabled={isExporting}
        onConfirm={confirmImport}
      />

      <AlertDialog
        open={resultDialog.open}
        /**
         * After a restore the extension must restart, so Esc and an outside
         * click do nothing: only the explicit button reloads. When nothing
         * was restored the dialog is an ordinary notice and closes freely.
         */
        onOpenChange={(open) => {
          if (!open && !reloadRequired) resultDialog.closeDialog()
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.migration.import_result.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.migration.import_result.description")}
            </AlertDialogDescription>
            {reloadRequired && (
              <p className="text-sm text-foreground">
                {t("settings.migration.import_result.reload_required")}
              </p>
            )}
            {importResult && importResult.skippedStorageKeys.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {t("settings.migration.import_result.skipped_private")}
              </p>
            )}
          </AlertDialogHeader>

          <div className="py-4 space-y-4">
            {importResult &&
              [
                {
                  label: t("settings.migration.import_result.labels.sync"),
                  result: importResult.syncStorage
                },
                {
                  label: t("settings.migration.import_result.labels.local"),
                  result: importResult.localStorage
                },
                {
                  label: t("settings.migration.import_result.labels.database"),
                  result: importResult.database
                },
                {
                  label: t("settings.migration.import_result.labels.vectorDb"),
                  result: importResult.dexie.vectorDb
                },
                {
                  label: t(
                    "settings.migration.import_result.labels.knowledgeDb"
                  ),
                  result: importResult.dexie.knowledgeDb
                }
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex flex-col gap-1 border-b pb-2 last:border-0 last:pb-0">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm">{item.label}</span>
                    <Badge
                      variant={
                        item.result.ok
                          ? "default"
                          : item.result.skipped
                            ? "secondary"
                            : "destructive"
                      }
                      className="gap-1">
                      {item.result.ok ? (
                        <CheckCircle className="icon-xs" />
                      ) : item.result.skipped ? null : (
                        <XCircle className="icon-xs" />
                      )}
                      {item.result.ok
                        ? t("settings.migration.import_result.status.success")
                        : item.result.skipped
                          ? t("settings.migration.import_result.status.skipped")
                          : t("settings.migration.import_result.status.failed")}
                    </Badge>
                  </div>
                  {!item.result.ok &&
                    !item.result.skipped &&
                    (item.result.errorKey || item.result.error) && (
                      <p className="text-xs text-destructive mt-1">
                        {item.result.errorKey
                          ? t(item.result.errorKey)
                          : item.result.error}
                      </p>
                    )}
                </div>
              ))}
          </div>

          <AlertDialogFooter>
            <AlertDialogAction onClick={closeResultDialogAndReload}>
              {reloadRequired
                ? t("settings.migration.import_result.reload_button")
                : t("common.close")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  )
}
