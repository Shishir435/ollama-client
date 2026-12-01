import { FileIcon, FileText, Loader2 } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import { getAllDocuments } from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import type { FileAttachment } from "@/types"
import { CopyButton } from "./copy-button"
import { PreviewSheet, PreviewTextBlock } from "./preview-sheet"

export interface FileAttachmentDisplayProps {
  attachments: FileAttachment[]
}

function getFileIcon(fileType: string) {
  if (fileType === "application/pdf" || fileType.includes("document")) {
    return <FileText className="icon-xs" />
  }
  return <FileIcon className="icon-xs" />
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export interface FileViewerSheetProps {
  file: FileAttachment
}

function FileViewerSheet({ file }: FileViewerSheetProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const sourceKey = JSON.stringify([file.fileId, file.textPreview])
  const [loadedText, setLoadedText] = useState<{
    sourceKey: string
    text: string
  } | null>(null)
  const [loadingSourceKey, setLoadingSourceKey] = useState<string | null>(null)
  const fullText =
    loadedText?.sourceKey === sourceKey
      ? loadedText.text
      : file.textPreview || ""
  const isLoading = loadingSourceKey === sourceKey

  useEffect(() => {
    if (!open) return

    if (!file.fileId) return

    async function fetchFullText() {
      setLoadingSourceKey(sourceKey)
      try {
        // Try to get full text from vector store
        const result = await getAllDocuments({
          fileId: file.fileId,
          type: "file"
        })

        if (result.documents.length > 0) {
          // Combine all chunks to get full text
          const combined = result.documents
            .map((doc) => doc.content)
            .join("\n\n")
          setLoadedText({ sourceKey, text: combined })
        } else {
          // Fallback to preview if no documents found
          setLoadedText({
            sourceKey,
            text: file.textPreview || t("common.no_content_available")
          })
        }
      } catch (error) {
        logger.error("Failed to fetch file content", "FileAttachmentDisplay", {
          error
        })
        setLoadedText({
          sourceKey,
          text: file.textPreview || t("chat.attachment.load_failed")
        })
      } finally {
        setLoadingSourceKey((current) =>
          current === sourceKey ? null : current
        )
      }
    }

    fetchFullText()
  }, [open, file.fileId, file.textPreview, sourceKey, t])

  const meta = (
    <>
      {file.fileType} • {formatFileSize(file.fileSize)}
      {file.processedAt && (
        <>
          {" "}
          •{" "}
          {t("chat.attachment.processed_at", {
            date: new Date(file.processedAt).toLocaleString()
          })}
        </>
      )}
    </>
  )

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        <Badge
          variant="secondary"
          className="cursor-pointer gap-1.5 pr-1 transition-colors hover:bg-secondary/80">
          {getFileIcon(file.fileType)}
          <span className="max-w-30 truncate">{file.fileName}</span>
          <span className="text-micro text-muted-foreground">
            {formatFileSize(file.fileSize)}
          </span>
        </Badge>
      </button>
      <PreviewSheet
        open={open}
        onOpenChange={setOpen}
        title={
          /**
           * Block-level flex, not inline-flex: an inline-flex box grows past
           * the header instead of shrinking, so the inner truncate never kicks
           * in and long names run under the close button.
           */
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0">{getFileIcon(file.fileType)}</span>
            <span className="min-w-0 flex-1 truncate">{file.fileName}</span>
          </span>
        }
        meta={
          <>
            {meta}
            {!isLoading && fullText && (
              <> • {t("tabs.inspector.chars", { count: fullText.length })}</>
            )}
          </>
        }
        actions={fullText ? <CopyButton text={fullText} /> : undefined}>
        {isLoading ? (
          <div className="flex items-center justify-center p-8 text-muted-foreground">
            <Loader2 className="mr-2 icon-xl animate-spin" />
            <span className="text-sm">{t("common.loading")}</span>
          </div>
        ) : (
          <PreviewTextBlock
            className="p-2"
            text={fullText}
            emptyText={t("tabs.inspector.no_content")}
          />
        )}
      </PreviewSheet>
    </>
  )
}

export function FileAttachmentDisplay({
  attachments
}: FileAttachmentDisplayProps) {
  if (!attachments || attachments.length === 0) {
    return null
  }

  return (
    <div className="flex flex-wrap gap-2 mb-2">
      {attachments.map((file, index) => (
        <FileViewerSheet key={file.fileId || index} file={file} />
      ))}
    </div>
  )
}
