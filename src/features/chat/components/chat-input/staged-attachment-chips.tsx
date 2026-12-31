import {
  AppWindow,
  FileText,
  Loader2,
  RotateCw,
  TriangleAlert,
  X
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import {
  PageLengthNote,
  PageReadButton
} from "@/features/chat/components/page-read"
import type { StagedSummaryPage } from "@/features/chat/lib/summary-page"
import { cn } from "@/lib/class-names"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { toDataUrl } from "@/lib/image-utils"
import type { ImageAttachment, PageReread } from "@/types"

const CHIP_CLS =
  "flex max-w-full items-center gap-1 rounded-control border py-0.5 pl-1.5 pr-0.5 text-xs"
const ICON_BUTTON_CLS =
  "size-6 shrink-0 rounded-control text-muted-foreground hover:text-foreground"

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
  page,
  readingPage = false,
  onReadPage,
  onRemovePage,
  onRemoveFile,
  onRetryFile,
  onRemoveImage
}: {
  states: FileProcessingState[]
  images?: ImageAttachment[]
  page?: StagedSummaryPage
  readingPage?: boolean
  onReadPage?: (how: PageReread) => void
  onRemovePage?: () => void
  onRemoveFile: (file: File) => void
  onRetryFile: (file: File) => void
  onRemoveImage: (imageId: string) => void
}) {
  const { t } = useTranslation()
  if (!page && states.length === 0 && images.length === 0) return null
  const seen = new Map<string, number>()

  return (
    <ul
      aria-label={t("chat.input.staged_attachments_label")}
      className="flex max-h-[min(6rem,18dvh)] flex-wrap gap-1 overflow-y-auto overscroll-contain pl-2 pr-14 pt-2">
      {page && (
        <li
          className={cn(
            CHIP_CLS,
            "border-border bg-surface-sunken text-muted-foreground"
          )}>
          <AppWindow aria-hidden className="icon-xs shrink-0" />
          <span title={page.title} className="min-w-0 truncate">
            {page.title}
          </span>
          <PageLengthNote text={page.content} />
          {onReadPage && (
            <PageReadButton
              title={page.title}
              text={page.content}
              read={page.read}
              busy={readingPage}
              onChange={onReadPage}
            />
          )}
          <TooltipActionButton
            variant="ghost"
            size="icon-sm"
            type="button"
            className={ICON_BUTTON_CLS}
            label={t("welcome.prompts.summarize.remove", {
              title: page.title
            })}
            onClick={onRemovePage}
            icon={X}
            iconClassName="icon-xs"
          />
        </li>
      )}
      {states.map((state) => {
        const failed = state.status === "error"
        const working =
          state.status === "queued" || state.status === "processing"
        const name = state.file.name
        const status = t(`file_upload.preview.status.${state.status}`)
        const fileKey = `${name}:${state.file.lastModified}:${state.file.size}`
        const occurrence = seen.get(fileKey) ?? 0
        seen.set(fileKey, occurrence + 1)
        return (
          <li
            key={`${fileKey}:${occurrence}`}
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
              <TooltipActionButton
                variant="ghost"
                size="icon-sm"
                type="button"
                className={ICON_BUTTON_CLS}
                label={t("file_upload.preview.retry_named", { name })}
                onClick={() => onRetryFile(state.file)}
                icon={RotateCw}
                iconClassName="icon-xs"
              />
            )}
            <TooltipActionButton
              variant="ghost"
              size="icon-sm"
              type="button"
              className={ICON_BUTTON_CLS}
              label={t("file_upload.preview.remove_named", { name })}
              onClick={() => onRemoveFile(state.file)}
              icon={X}
              iconClassName="icon-xs"
            />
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
          <TooltipActionButton
            variant="ghost"
            size="icon-sm"
            type="button"
            className={ICON_BUTTON_CLS}
            label={t("chat.input.images.remove", { name: image.fileName })}
            onClick={() => onRemoveImage(image.imageId)}
            icon={X}
            iconClassName="icon-xs"
          />
        </li>
      ))}
    </ul>
  )
}
