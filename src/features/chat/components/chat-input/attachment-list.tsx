import { ChevronDown, FileText, X } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { EmptyState } from "@/components/feedback"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from "@/components/ui/collapsible"
import { cn } from "@/lib/class-names"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { toDataUrl } from "@/lib/image-utils"
import type { ImageAttachment } from "@/types"
import { CopyButton } from "../copy-button"
import { PreviewTextBlock } from "../preview-sheet"

export interface AttachmentListProps {
  processingStates: FileProcessingState[]
  onRemove: (file: File) => void
  images?: ImageAttachment[]
  onRemoveImage?: (imageId: string) => void
}

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Staged attachments (files + images) with expandable per-file previews and
 * remove buttons. Layout-agnostic: the parent owns scrolling and padding, so
 * it can live inline in the Context sheet or any future container.
 */
export function AttachmentList({
  processingStates,
  onRemove,
  images = [],
  onRemoveImage
}: AttachmentListProps) {
  const { t } = useTranslation()
  const [expandedFile, setExpandedFile] = useState<File | null>(null)
  const successfulStates = processingStates.filter(
    (state) => state.status === "success"
  )

  return (
    <div className="space-y-2">
      {images.length > 0 && (
        /**
         * A responsive grid rather than fixed 64px tiles in a flex-wrap. In the
         * Context sheet's attachments view the old thumbnails read as two stamps
         * stranded in an otherwise empty full-height sheet; tiles that divide the
         * available width fill it at any count, and `auto-fill` still packs a
         * long list four to a row.
         */
        <div className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2 pb-1">
          {images.map((image) => (
            <div
              key={image.imageId}
              className="group relative aspect-square overflow-hidden rounded-panel border border-border bg-surface-sunken">
              <img
                src={toDataUrl(image.mimeType, image.base64)}
                alt={image.fileName}
                className="size-full object-cover"
              />
              {onRemoveImage && (
                <TooltipActionButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute right-0.5 top-0.5 size-6 rounded-full bg-surface-overlay text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                  onClick={() => onRemoveImage(image.imageId)}
                  label={t("chat.input.images.remove", {
                    name: image.fileName
                  })}
                  icon={<X className="icon-xs" />}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {successfulStates.length === 0 && images.length === 0 && (
        <EmptyState
          density="compact"
          icon={FileText}
          title={t("file_upload.area.empty_hint")}
          className="rounded-control border border-border bg-surface-sunken"
        />
      )}
      {successfulStates.map((state) => {
        const previewText = state.result?.text?.trim() ?? ""
        const previewCharCount = previewText.length
        const isOpen = expandedFile === state.file

        return (
          <Collapsible
            key={`${state.file.name}:${state.file.lastModified}:${state.file.size}`}
            open={isOpen}
            onOpenChange={(nextOpen) =>
              setExpandedFile(nextOpen ? state.file : null)
            }>
            <div className="overflow-hidden rounded-panel border border-border bg-surface-sunken">
              <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
                <CollapsibleTrigger
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2 text-left",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  )}>
                  <FileText className="icon-sm shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {state.file.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatFileSize(state.file.size)}
                  </span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground min-[24rem]:inline">
                    {t("tabs.inspector.chars", {
                      count: previewCharCount
                    })}
                  </span>
                  <ChevronDown
                    aria-hidden
                    className={cn(
                      "icon-xs shrink-0 text-muted-foreground",
                      isOpen && "rotate-180"
                    )}
                  />
                </CollapsibleTrigger>
                {previewText && <CopyButton text={previewText} />}
                <TooltipActionButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 shrink-0 rounded-control text-muted-foreground hover:text-foreground"
                  onClick={() => onRemove(state.file)}
                  label={t("file_upload.preview.remove_named", {
                    name: state.file.name
                  })}
                  icon={<X className="icon-xs" />}
                />
              </div>
              <CollapsibleContent>
                <div className="border-t border-border">
                  <div className="max-h-[min(22rem,45vh)] overflow-y-auto overflow-x-hidden">
                    <PreviewTextBlock
                      text={previewText}
                      emptyText={t("file_upload.area.files_ready", {
                        count: 1
                      })}
                      className="p-3"
                    />
                  </div>
                </div>
              </CollapsibleContent>
            </div>
          </Collapsible>
        )
      })}
    </div>
  )
}
