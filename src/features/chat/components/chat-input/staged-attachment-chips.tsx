import {
  AppWindow,
  FileText,
  Loader2,
  RotateCw,
  TriangleAlert,
  X
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/class-names"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { toDataUrl } from "@/lib/image-utils"
import type { ImageAttachment } from "@/types"

const CHIP_CLS =
  "flex max-w-full items-center gap-1 rounded-control border py-0.5 pl-1.5 pr-0.5 text-xs"
const ICON_BUTTON_CLS =
  "shrink-0 rounded-control p-0.5 hover:bg-state-hover hover:text-foreground"

/**
 * Everything staged for the next message, shown where the user is about to
 * press Enter: files still being read, files that are ready, files that
 * failed, and images. A file reached the Context sheet only once it was ready
 * and a failure was a toast, so a dropped PDF was invisible until then and a
 * quick send went out without it.
 */
export function StagedAttachmentChips({
  states,
  images = [],
  pageTitle,
  onRemovePage,
  onRemoveFile,
  onRetryFile,
  onRemoveImage
}: {
  states: FileProcessingState[]
  images?: ImageAttachment[]
  pageTitle?: string
  onRemovePage?: () => void
  onRemoveFile: (file: File) => void
  onRetryFile: (file: File) => void
  onRemoveImage: (imageId: string) => void
}) {
  const { t } = useTranslation()
  if (!pageTitle && states.length === 0 && images.length === 0) return null

  return (
    <ul
      aria-label={t("chat.input.staged_attachments_label")}
      className="flex flex-wrap gap-1 px-3 pt-2">
      {pageTitle && (
        <li
          className={cn(
            CHIP_CLS,
            "border-border bg-surface-sunken text-muted-foreground"
          )}>
          <AppWindow aria-hidden className="icon-xs shrink-0" />
          <span title={pageTitle} className="min-w-0 truncate">
            {pageTitle}
          </span>
          <button
            type="button"
            className={ICON_BUTTON_CLS}
            aria-label={t("welcome.prompts.summarize.remove", {
              title: pageTitle
            })}
            title={t("welcome.prompts.summarize.remove", { title: pageTitle })}
            onClick={onRemovePage}>
            <X aria-hidden className="icon-xs" />
          </button>
        </li>
      )}
      {states.map((state) => {
        const failed = state.status === "error"
        const working =
          state.status === "queued" || state.status === "processing"
        const name = state.file.name
        const status = t(`file_upload.preview.status.${state.status}`)
        return (
          <li
            key={`${name}:${state.file.lastModified}:${state.file.size}`}
            data-status={state.status}
            title={failed ? state.error : undefined}
            aria-label={
              failed && state.error
                ? t("file_upload.preview.aria_label_error", {
                    name,
                    status,
                    error: state.error
                  })
                : t("file_upload.preview.aria_label", { name, status })
            }
            className={cn(
              CHIP_CLS,
              failed
                ? "border-destructive/40 bg-tint-danger text-destructive"
                : "border-border bg-surface-sunken text-muted-foreground"
            )}>
            {failed ? (
              <TriangleAlert aria-hidden className="icon-xs shrink-0" />
            ) : working ? (
              <Loader2 aria-hidden className="icon-xs shrink-0 animate-spin" />
            ) : (
              <FileText aria-hidden className="icon-xs shrink-0" />
            )}
            <span className="min-w-0 truncate">{name}</span>
            {failed && state.error && (
              <span className="sr-only">{state.error}</span>
            )}
            {failed && (
              <button
                type="button"
                className={ICON_BUTTON_CLS}
                aria-label={t("file_upload.preview.retry_named", { name })}
                title={t("file_upload.preview.retry_named", { name })}
                onClick={() => onRetryFile(state.file)}>
                <RotateCw aria-hidden className="icon-xs" />
              </button>
            )}
            <button
              type="button"
              className={ICON_BUTTON_CLS}
              aria-label={t("file_upload.preview.remove_named", { name })}
              title={t("file_upload.preview.remove_named", { name })}
              onClick={() => onRemoveFile(state.file)}>
              <X aria-hidden className="icon-xs" />
            </button>
          </li>
        )
      })}
      {images.map((image) => (
        <li
          key={image.imageId}
          className={cn(
            CHIP_CLS,
            "border-border bg-surface-sunken text-muted-foreground"
          )}>
          <img
            src={toDataUrl(image.mimeType, image.base64)}
            alt=""
            className="icon-sm shrink-0 rounded-control object-cover"
          />
          <span className="min-w-0 truncate">{image.fileName}</span>
          <button
            type="button"
            className={ICON_BUTTON_CLS}
            aria-label={t("chat.input.images.remove", { name: image.fileName })}
            title={t("chat.input.images.remove", { name: image.fileName })}
            onClick={() => onRemoveImage(image.imageId)}>
            <X aria-hidden className="icon-xs" />
          </button>
        </li>
      ))}
    </ul>
  )
}
