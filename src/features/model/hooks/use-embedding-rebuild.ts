import { useCallback, useState } from "react"
import { clearEmbeddingCache } from "@/application/embeddings/embedding-service"
import { useAutoEmbedMessages } from "@/features/chat/hooks/use-auto-embed-messages"
import { getEmbeddableMessagesBySession } from "@/features/chat/utils/embedding-backfill"
import { rebuildEmbeddings } from "@/features/context/lib/embedding-rebuild"
import { clearVectorsForRebuild } from "@/lib/embeddings/vector-store"
import {
  documentChunkCounts,
  reindexDocument
} from "@/lib/knowledge/document-library"
import { logger } from "@/lib/logger"

export interface RebuildProgress {
  current: number
  total: number
}

export interface UseEmbeddingRebuildOptions {
  /** When true, re-embed all chat messages after clearing vectors. */
  memoryEnabled: boolean
  /** Called after vectors are cleared, and once rebuild is done. */
  onStoreChanged?: () => Promise<void> | void
}

export interface UseEmbeddingRebuildResult {
  isRebuilding: boolean
  progress: RebuildProgress | null
  error: string | null
  complete: boolean
  /** Files the last rebuild left on their old passages. */
  failedFiles: number
  rebuild: () => Promise<void>
  /** Drop the success state — useful when the user dismisses the success banner. */
  resetComplete: () => void
}

/**
 * "Rebuild all embeddings" flow.
 *
 * Steps:
 *   1. Clear the in-memory embedding cache.
 *   2. Clear chat vectors. File passages stay, because they hold the only
 *      copy of an uploaded file's text.
 *   3. (When `memoryEnabled`) iterate every session's embeddable
 *      messages and re-embed them in batches, reporting progress.
 *   4. Re-embed each file from its saved passages. A file that fails keeps the
 *      ones it had and is counted in `failedFiles`.
 *
 * Errors from any step are caught and surfaced via `error`; the hook
 * never throws. `onStoreChanged` fires after the clear and after the
 * rebuild so callers can refresh dependent UI (e.g. dimension stats).
 */
export const useEmbeddingRebuild = ({
  memoryEnabled,
  onStoreChanged
}: UseEmbeddingRebuildOptions): UseEmbeddingRebuildResult => {
  const [isRebuilding, setIsRebuilding] = useState(false)
  const [progress, setProgress] = useState<RebuildProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [complete, setComplete] = useState(false)
  const [failedFiles, setFailedFiles] = useState(0)

  const { embedMessages } = useAutoEmbedMessages()

  const rebuild = useCallback(async () => {
    setIsRebuilding(true)
    setError(null)
    setComplete(false)
    setFailedFiles(0)
    setProgress(null)

    try {
      const result = await rebuildEmbeddings({
        memoryEnabled,
        clearEmbeddingCache,
        clearVectors: clearVectorsForRebuild,
        getEmbeddableMessagesBySession,
        embedMessages,
        countFilePassages: documentChunkCounts,
        reembedFile: reindexDocument,
        onProgress: setProgress,
        onVectorsCleared: onStoreChanged,
        onFileError: (fileId, fileError) =>
          logger.warn("Failed to re-embed a file", "useEmbeddingRebuild", {
            fileId,
            error: fileError
          })
      })

      setFailedFiles(result.failedFiles)
      setComplete(result.failedFiles === 0)
      await onStoreChanged?.()
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Failed to rebuild embeddings"
      logger.error("Failed to rebuild embeddings", "useEmbeddingRebuild", {
        error: e
      })
      setError(message)
    } finally {
      setIsRebuilding(false)
    }
  }, [embedMessages, memoryEnabled, onStoreChanged])

  const resetComplete = useCallback(() => setComplete(false), [])

  return {
    isRebuilding,
    progress,
    error,
    complete,
    failedFiles,
    rebuild,
    resetComplete
  }
}
