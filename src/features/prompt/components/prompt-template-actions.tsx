import { Download, MoreHorizontal, RotateCcw, Upload } from "lucide-react"
import { useRef } from "react"
import { useTranslation } from "react-i18next"
import { z } from "zod"
import { ConfirmActionDialog } from "@/components/settings"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { useConfirmAction } from "@/hooks/use-confirm-action"
import { useToast } from "@/hooks/use-toast"
import { logger } from "@/lib/logger"
import { safeJsonParse } from "@/lib/safe-json-parse"

export interface PromptTemplateActionsProps {
  onExport: () => void
  onImport: (templates: unknown) => void
  onReset: () => void
}

export const PromptTemplateActions = ({
  onExport,
  onImport,
  onReset
}: PromptTemplateActionsProps) => {
  const { t } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const resetDialog = useConfirmAction()
  const { toast } = useToast()

  const handleResetConfirm = () => {
    resetDialog.closeDialog()
    onReset()
  }

  const handleImportFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (e) => {
      // TODO: after production soak (2026-Q3), switch to z.array(PromptTemplateSchema)
      // and let hook handle per-item skip. Remove the lenient unknown[] approach.
      const result = safeJsonParse(
        e.target?.result as string,
        z.array(z.unknown())
      )
      if (!result.success) {
        logger.error("Failed to import templates", "PromptTemplateActions", {
          error: result.error
        })
        toast({
          description: t("settings.prompts.import_failed"),
          variant: "destructive"
        })
        return
      }
      onImport(result.data)
    }
    reader.readAsText(file)

    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              aria-label={t("settings.prompts.more_actions")}
            />
          }>
          <MoreHorizontal className="icon-xs" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={onExport}>
            <Download className="icon-xs" />
            {t("settings.prompts.export")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
            <Upload className="icon-xs" />
            {t("settings.prompts.import")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => resetDialog.openDialog()}
            className="text-destructive">
            <RotateCcw className="icon-xs" />
            {t("settings.prompts.reset")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmActionDialog
        open={resetDialog.open}
        onOpenChange={resetDialog.onOpenChange}
        title={t("settings.prompts.reset_dialog.title")}
        description={t("settings.prompts.reset_dialog.description")}
        confirmLabel={t("settings.prompts.reset_dialog.confirm")}
        cancelLabel={t("settings.prompts.reset_dialog.cancel")}
        destructive
        onConfirm={handleResetConfirm}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        onChange={handleImportFile}
        style={{ display: "none" }}
      />
    </>
  )
}
