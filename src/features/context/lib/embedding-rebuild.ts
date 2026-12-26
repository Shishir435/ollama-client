import type { ChatMessage } from "@/types"

export interface RebuildProgress {
  current: number
  total: number
}

export interface RebuildResult extends RebuildProgress {
  /** Files that kept their old passages because they could not be embedded. */
  failedFiles: number
}

export interface RebuildEmbeddingsOptions {
  memoryEnabled: boolean
  clearEmbeddingCache: () => void
  /** Clears what the rebuild can make again. File passages stay. */
  clearVectors: () => Promise<unknown>
  getEmbeddableMessagesBySession: () => Promise<{
    messagesBySession: Map<string, ChatMessage[]>
    totalMessages: number
  }>
  embedMessages: (messages: ChatMessage[], sessionId: string) => Promise<void>
  /** Uploaded files by id, with how many passages each one has. */
  countFilePassages: () => Promise<Map<string, number>>
  /** Embeds one file from its saved text, replacing its passages at the end. */
  reembedFile: (
    fileId: string,
    onProgress: (done: number) => void
  ) => Promise<void>
  onProgress?: (progress: RebuildProgress) => void
  onVectorsCleared?: () => void | Promise<void>
  onFileError?: (fileId: string, error: unknown) => void
  pauseMs?: number
}

export const rebuildEmbeddings = async ({
  memoryEnabled,
  clearEmbeddingCache,
  clearVectors,
  getEmbeddableMessagesBySession,
  embedMessages,
  countFilePassages,
  reembedFile,
  onProgress,
  onVectorsCleared,
  onFileError,
  pauseMs = 100
}: RebuildEmbeddingsOptions): Promise<RebuildResult> => {
  clearEmbeddingCache()

  const files = await countFilePassages()
  const { messagesBySession, totalMessages } = memoryEnabled
    ? await getEmbeddableMessagesBySession()
    : { messagesBySession: new Map<string, ChatMessage[]>(), totalMessages: 0 }
  const total = [...files.values()].reduce(
    (sum, passages) => sum + passages,
    totalMessages
  )
  let current = 0

  onProgress?.({ current, total })
  await clearVectors()
  await onVectorsCleared?.()

  for (const [sessionId, messages] of messagesBySession.entries()) {
    if (messages.length === 0) continue

    await embedMessages(messages, sessionId)
    current += messages.length
    onProgress?.({ current, total })

    if (pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs))
    }
  }

  let failedFiles = 0
  for (const [fileId, passages] of files) {
    const before = current
    try {
      await reembedFile(fileId, (done) =>
        onProgress?.({ current: before + Math.min(done, passages), total })
      )
    } catch (error) {
      failedFiles += 1
      onFileError?.(fileId, error)
    }
    current = before + passages
    onProgress?.({ current, total })
  }

  return { current, total, failedFiles }
}
