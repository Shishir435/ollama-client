import { Camera, ChevronRight, FileText, Lock, Paperclip } from "lucide-react"
import { type ReactNode, useRef } from "react"
import { useTranslation } from "react-i18next"
import { ListRowButton, ListRowTitle, SwitchRow } from "@/components/layout"
import { Button } from "@/components/ui/button"
import type { ContextToggleAction } from "@/features/chat/hooks/use-context-settings"
import { ChatConnectorPicker } from "@/features/connectors/components/chat-connector-picker"
import { FilePickerInput } from "@/features/file-upload/components/file-upload-button"
import { SessionInstructionsField } from "./session-instructions-field"

interface ContextMainViewProps {
  toggleActions: ContextToggleAction[]
  attachmentCount: number
  disabled: boolean
  acceptImages: boolean
  showScreenshot: boolean
  onFilesSelected?: (files: FileList) => void
  onCaptureScreenshot?: () => void
  onOpenAttachments: () => void
  onOpenPermissions: () => void
  /** The tab list, mounted only while tab access is on. */
  tabList?: ReactNode
}

const Group = ({
  title,
  note,
  children
}: {
  title: string
  note?: string
  children: ReactNode
}) => (
  <section className="shrink-0">
    <h3 className="px-2.5 pb-0.5 text-sm font-semibold">{title}</h3>
    {children}
    {note && (
      <p className="px-2.5 pt-0.5 text-2xs text-muted-foreground">{note}</p>
    )}
  </section>
)

/**
 * From what the next message carries, to what this chat may use, to what holds
 * for every chat. The groups scroll together; only a long tab list scrolls on
 * its own.
 */
export const ContextMainView = ({
  toggleActions,
  attachmentCount,
  disabled,
  acceptImages,
  showScreenshot,
  onFilesSelected,
  onCaptureScreenshot,
  onOpenAttachments,
  onOpenPermissions,
  tabList
}: ContextMainViewProps) => {
  const { t } = useTranslation()
  const pickerRef = useRef<HTMLInputElement>(null)
  const switches = (scope: ContextToggleAction["scope"]) =>
    toggleActions
      .filter((action) => action.scope === scope)
      .map(({ key, scope: _scope, ...action }) => (
        <SwitchRow key={key} {...action} />
      ))

  return (
    <div className="scroll-fade-y flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain pt-1 pb-2">
      <div className="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2 px-2.5 empty:hidden">
        {onFilesSelected && (
          <>
            <FilePickerInput
              ref={pickerRef}
              acceptImages={acceptImages}
              disabled={disabled}
              onFilesSelected={onFilesSelected}
            />
            <Button
              type="button"
              variant="outline"
              className="h-9 min-w-0"
              disabled={disabled}
              title={t(
                acceptImages
                  ? "file_upload.button.formats_with_images"
                  : "file_upload.button.formats"
              )}
              onClick={() => pickerRef.current?.click()}>
              <Paperclip className="icon-sm" />
              <span className="truncate">
                {t(
                  acceptImages
                    ? "file_upload.button.aria_label_with_images"
                    : "file_upload.button.aria_label"
                )}
              </span>
            </Button>
          </>
        )}
        {showScreenshot && onCaptureScreenshot && (
          <Button
            type="button"
            variant="outline"
            className="h-9 min-w-0"
            disabled={disabled}
            onClick={onCaptureScreenshot}>
            <Camera className="icon-sm" />
            <span className="truncate">{t("chat.input.screenshot")}</span>
          </Button>
        )}
      </div>
      {attachmentCount > 0 && (
        <ListRowButton
          className="-my-2 shrink-0"
          leading={<FileText className="icon-sm text-muted-foreground" />}
          trailing={<ChevronRight className="icon-sm text-muted-foreground" />}
          onClick={onOpenAttachments}>
          <ListRowTitle className="font-normal">
            {t("chat.input.attachments", { count: attachmentCount })}
          </ListRowTitle>
        </ListRowButton>
      )}
      {tabList}
      <Group
        title={t("chat.context.chat_group")}
        note={t("chat.context.per_chat_note")}>
        {switches("chat")}
        <ChatConnectorPicker disabled={disabled} />
        <SessionInstructionsField />
      </Group>
      <Group title={t("chat.context.all_group")}>
        {switches("all")}
        <ListRowButton
          leading={<Lock className="icon-sm text-muted-foreground" />}
          trailing={<ChevronRight className="icon-sm text-muted-foreground" />}
          onClick={onOpenPermissions}>
          <ListRowTitle className="font-normal text-foreground">
            {t("settings.permissions.title")}
          </ListRowTitle>
        </ListRowButton>
      </Group>
    </div>
  )
}
