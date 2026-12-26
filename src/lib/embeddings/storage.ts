import { EmbeddingService } from "@/application/embeddings/embedding-service"
import { anySignal } from "@/lib/any-signal"
import {
  DEFAULT_EMBEDDING_MODEL,
  normalizeEmbeddingModelName
} from "@/lib/constants"
import { keywordIndexManager } from "@/lib/embeddings/keyword-index"
import { createAppError } from "@/lib/error-utils"
import { createLimiter } from "@/lib/limiter"
import { logger } from "@/lib/logger"
import { isTemporaryChatId, isTemporaryRowId } from "@/lib/temporary-chat"
import { estimateTokens } from "./chunker"
import { getEmbeddingConfig } from "./config"
import { vectorDb } from "./db"
import { normalizeVector } from "./math"
import {
  fenceMessageVectors,
  fenceSessionVectors,
  messageChunkIdentity
} from "./message-revisions"
import { BUNDLED_MODEL } from "./native/constants"
import { bundledConcurrency } from "./native/pool-size"
import { readNativeIndexState } from "./native/state"
import type { VectorDocument } from "./types"
import { matchesVectorType } from "./types"
import { announceVectorChange } from "./vector-change-signal"
import { encodeVectorDocument, vectorDimension } from "./vector-codec"
import { VectorStorageFullError } from "./vector-storage-full"
import {
  noteVectorStorageFull,
  noteVectorStorageHasRoom
} from "./vector-storage-full-notice"
import {
  applyVectorStorageChanges,
  emptyVectorStorageStats,
  estimateVectorStorageSize,
  VECTOR_STORAGE_STATS_ID
} from "./vector-storage-stats"

export const estimateStorageSize = estimateVectorStorageSize

const deleteVectorIds = async (ids: number[]): Promise<VectorDocument[]> => {
  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length === 0) return []

  return vectorDb.transaction(
    "rw",
    vectorDb.vectors,
    vectorDb.vectorStats,
    async () => {
      const existing = (await vectorDb.vectors.bulkGet(uniqueIds)).filter(
        (doc): doc is VectorDocument => doc !== undefined
      )
      const existingIds = existing
        .map((doc) => doc.id)
        .filter((id): id is number => id !== undefined)
      if (existingIds.length > 0) {
        await vectorDb.vectors.bulkDelete(existingIds)
        await applyVectorStorageChanges(
          vectorDb.vectorStats,
          existing.map((before) => ({ before }))
        )
      }
      return existing
    }
  )
}

const removeVectorIdsFromIndexes = (ids: number[]): void => {
  if (ids.length === 0) return
  for (const id of ids) {
    keywordIndexManager.removeDocument(id)
  }
}

/**
 * Stores a document with its embedding in the vector database
 * Optimized with storage limit checking and auto-cleanup
 * Includes deduplication check to prevent storing duplicate content
 */
const insertVector = async (
  content: string,
  embedding: number[],
  metadata: VectorDocument["metadata"],
  onAdded: () => void
): Promise<number> => {
  const config = await getEmbeddingConfig()
  const resolvedMetadata: VectorDocument["metadata"] = {
    ...metadata,
    embeddingDim: metadata.embeddingDim ?? embedding.length
  }

  // Check for duplicate content in the same context (sessionId/fileId/url)
  // This prevents storing the same content multiple times
  if (resolvedMetadata.sessionId && resolvedMetadata.messageId === undefined) {
    const existing = await vectorDb.vectors
      .where("metadata.sessionId")
      .equals(resolvedMetadata.sessionId)
      .filter((doc) => {
        // If messageId is provided, check that too
        if (resolvedMetadata.messageId && doc.metadata.messageId) {
          return doc.metadata.messageId === resolvedMetadata.messageId
        }
        return doc.content === content
      })
      .first()

    // Optimization: If messageId is present, we can query by it directly if we had a compound index or just check it first?
    // Current schema: messageId is indexed.
    // So we can do:
    if (!existing && resolvedMetadata.messageId) {
      // Double check by messageId directly to be sure
      const existingById = await vectorDb.vectors
        .where("metadata.messageId")
        .equals(resolvedMetadata.messageId)
        .first()
      if (existingById) return existingById.id || 0
    }

    if (existing) {
      // Return existing ID instead of creating duplicate
      return existing.id || 0
    }
  }

  // Check file limits
  if (config.maxEmbeddingsPerFile > 0 && resolvedMetadata.fileId) {
    const fileVectors = await vectorDb.vectors
      .where("metadata.fileId")
      .equals(resolvedMetadata.fileId)
      .count()

    if (fileVectors >= config.maxEmbeddingsPerFile) {
      throw createAppError(
        `Maximum embeddings per file (${config.maxEmbeddingsPerFile}) reached`,
        { kind: "validation" }
      )
    }
  }

  // Auto-cleanup if enabled
  if (config.autoCleanup) {
    const cutoffDate = Date.now() - config.cleanupDaysOld * 24 * 60 * 60 * 1000
    const expiredIds = await vectorDb.vectors
      .where("metadata.timestamp")
      .below(cutoffDate)
      .primaryKeys()
    if (expiredIds.length > 0) {
      const deleted = await deleteVectorIds(expiredIds)
      removeVectorIdsFromIndexes(
        deleted.flatMap((doc) => (doc.id ? [doc.id] : []))
      )
    }
  }

  // Normalize embedding for faster similarity searches
  const { normalized, norm } = normalizeVector(embedding)

  let added = false
  const id = await vectorDb.transaction(
    "rw",
    [
      vectorDb.vectors,
      vectorDb.embeddingState,
      vectorDb.messageState,
      vectorDb.deletedSessions,
      vectorDb.vectorStats
    ],
    async () => {
      if (
        resolvedMetadata.type === "chat" &&
        resolvedMetadata.sessionId &&
        (await vectorDb.deletedSessions.get(resolvedMetadata.sessionId))
      )
        return 0
      if (resolvedMetadata.messageId !== undefined) {
        const owner = await vectorDb.messageState.get(
          resolvedMetadata.messageId
        )
        if (
          !owner ||
          owner.deleted ||
          !resolvedMetadata.messageRevision ||
          owner.revision !== resolvedMetadata.messageRevision ||
          owner.token !== resolvedMetadata.messageIndexToken
        )
          return 0
        const identity = messageChunkIdentity(resolvedMetadata)
        const existing = await vectorDb.vectors
          .where("metadata.messageId")
          .equals(resolvedMetadata.messageId)
          .filter((doc) => messageChunkIdentity(doc.metadata) === identity)
          .first()
        if (existing?.id !== undefined) return existing.id
      }
      const state = await readNativeIndexState()
      if (
        (state.mode === "bundled" &&
          resolvedMetadata.embeddingModel !== BUNDLED_MODEL) ||
        (state.mode === "external" &&
          resolvedMetadata.embeddingModel === BUNDLED_MODEL)
      )
        throw new Error("Embedding selection changed. Please retry indexing.")
      const document = encodeVectorDocument({
        content,
        embedding,
        normalizedEmbedding: normalized,
        norm,
        metadata: resolvedMetadata
      })
      if (config.maxStorageSize > 0) {
        const stats = await vectorDb.vectorStats.get(VECTOR_STORAGE_STATS_ID)
        if (
          (stats?.totalBytes ?? 0) + estimateVectorStorageSize(document) >
          config.maxStorageSize * 1024 * 1024
        )
          throw new VectorStorageFullError(config.maxStorageSize)
      }
      const id = await vectorDb.vectors.add(document)
      await applyVectorStorageChanges(vectorDb.vectorStats, [
        { after: { ...document, id } }
      ])
      added = true
      return id
    }
  )
  if (id === 0) return 0
  if (added) onAdded()

  // Add to keyword index for full-text search
  keywordIndexManager.addDocument(id, content, {
    id,
    content,
    embedding,
    normalizedEmbedding: normalized,
    norm,
    metadata: resolvedMetadata
  })

  return id
}

/**
 * Stores one vector, and tells the side panel when the limit refuses it. The
 * marker is cleared only by a vector that was actually added: a duplicate
 * returns its existing id without ever meeting the limit.
 */
export const storeVector = async (
  content: string,
  embedding: number[],
  metadata: VectorDocument["metadata"]
): Promise<number> => {
  if (
    isTemporaryChatId(metadata.sessionId) ||
    isTemporaryRowId(metadata.messageId)
  )
    return 0
  let added = false
  try {
    const id = await insertVector(content, embedding, metadata, () => {
      added = true
    })
    if (added) await noteVectorStorageHasRoom()
    return id
  } catch (error) {
    if (error instanceof VectorStorageFullError)
      await noteVectorStorageFull(error.maxMegabytes)
    throw error
  }
}

/**
 * Deletes vectors by metadata filters
 */
export const deleteVectors = async (filters: {
  type?: VectorDocument["metadata"]["type"]
  source?: string
  sessionId?: string
  fileId?: string
  url?: string
  messageId?: number
  /** The caller indexes these messages again, so they are not "cleared". */
  rebuilding?: boolean
}): Promise<number> => {
  const { type, source, sessionId, fileId, url, messageId } = filters
  const allChatsReason = filters.rebuilding ? "rebuilding" : "cleared"

  // Start from an indexed scope before materializing rows for deletion/fencing.
  let query = fileId
    ? vectorDb.vectors.where("metadata.fileId").equals(fileId)
    : sessionId
      ? vectorDb.vectors.where("metadata.sessionId").equals(sessionId)
      : messageId !== undefined
        ? vectorDb.vectors.where("metadata.messageId").equals(messageId)
        : url
          ? vectorDb.vectors.where("metadata.url").equals(url)
          : type && type !== "file"
            ? vectorDb.vectors.where("metadata.type").equals(type)
            : vectorDb.vectors.toCollection()

  if (type) {
    query = query.filter((v) => matchesVectorType(v.metadata.type, type))
  }
  if (source) {
    query = query.filter((v) => v.metadata.source === source)
  }
  if (sessionId) {
    query = query.filter((v) => v.metadata.sessionId === sessionId)
  }
  if (fileId) {
    query = query.filter((v) => v.metadata.fileId === fileId)
  }
  if (url) {
    query = query.filter((v) => v.metadata.url === url)
  }
  if (messageId) {
    query = query.filter((v) => v.metadata.messageId === messageId)
  }
  const matches = await query.toArray()
  if (type === "chat" && !sessionId && messageId === undefined) {
    const states = await vectorDb.messageState.toArray()
    await fenceMessageVectors(
      states.map((state) => state.messageId),
      allChatsReason
    )
  }
  if (sessionId && type === "chat") await fenceSessionVectors(sessionId)
  const messageIds =
    messageId !== undefined
      ? [messageId]
      : matches.flatMap((doc) =>
          doc.metadata.messageId !== undefined ? [doc.metadata.messageId] : []
        )
  if (messageIds.length)
    await fenceMessageVectors(
      [...new Set(messageIds)],
      type === "chat" && !sessionId && messageId === undefined
        ? allChatsReason
        : "deleted"
    )
  const ids = matches
    .map((doc) => doc.id)
    .filter((id): id is number => id !== undefined)
  if (ids.length > 0) {
    await deleteVectorIds(ids)
    // Fencing may have removed these rows before the stats-aware delete ran,
    // but the IDs still need to leave the in-memory search indexes.
    removeVectorIdsFromIndexes(ids)
  }

  return matches.length
}

/** Removes matching pre-message-id chat rows through the stats-aware path. */
export const removeLegacyChatVectors = async (
  sessionId: string,
  content: string
): Promise<number> => {
  const legacy = await vectorDb.vectors
    .where("metadata.sessionId")
    .equals(sessionId)
    .filter((doc) => doc.content === content && !doc.metadata.messageId)
    .toArray()
  const ids = legacy.flatMap((vector) =>
    vector.id === undefined ? [] : [vector.id]
  )
  const deleted = await deleteVectorIds(ids)
  removeVectorIdsFromIndexes(
    deleted.flatMap((vector) => (vector.id === undefined ? [] : [vector.id]))
  )
  return deleted.length
}

/**
 * Gets storage statistics
 */
export const getStorageStats = async (): Promise<{
  totalVectors: number
  totalSizeMB: number
  byType: Record<string, number>
}> => {
  const stats =
    (await vectorDb.vectorStats.get(VECTOR_STORAGE_STATS_ID)) ??
    emptyVectorStorageStats()
  return {
    totalVectors: stats.totalVectors,
    totalSizeMB: stats.totalBytes / (1024 * 1024),
    byType: stats.byType
  }
}

/**
 * Gets embedding dimension statistics for health checks
 */
export const getEmbeddingDimensionStats = async (): Promise<{
  totalVectors: number
  byDimension: Record<string, number>
  mixedDimensions: boolean
  dominantDimension: number | null
}> => {
  const byDimension: Record<string, number> = {}
  let totalVectors = 0

  await vectorDb.vectors.each((doc) => {
    totalVectors += 1
    const dimension = doc.metadata?.embeddingDim ?? vectorDimension(doc)
    if (!dimension) return
    const key = String(dimension)
    byDimension[key] = (byDimension[key] || 0) + 1
  })

  const dimensionEntries = Object.entries(byDimension)
  const dominantEntry =
    dimensionEntries.length > 0
      ? dimensionEntries.reduce(
          (acc, entry) => (entry[1] > acc[1] ? entry : acc),
          dimensionEntries[0]
        )
      : null

  return {
    totalVectors,
    byDimension,
    mixedDimensions: dimensionEntries.length > 1,
    dominantDimension: dominantEntry ? Number(dominantEntry[0]) : null
  }
}

/**
 * Whether any saved vector was made by `model`. Search only ranks vectors
 * whose model matches the active one (`search.ts`), so after a switch without
 * a rebuild the index can hold rows and still answer nothing. An empty store
 * counts as matching: there is nothing indexed to be stale.
 *
 * Stops at the first matching row; only a store with no match is read through.
 */
export const hasVectorsForEmbeddingModel = async (
  model: string
): Promise<boolean> => {
  if ((await vectorDb.vectors.count()) === 0) return true
  const requested = normalizeEmbeddingModelName(model)
  const match = await vectorDb.vectors
    .filter(
      (doc) =>
        normalizeEmbeddingModelName(
          doc.metadata?.embeddingModel || DEFAULT_EMBEDDING_MODEL
        ) === requested
    )
    .first()
  return Boolean(match)
}

/**
 * Retrieves vectors by context filters
 */
export const getVectorsByContext = async (filters: {
  sessionId?: string
  fileId?: string
  type?: VectorDocument["metadata"]["type"]
}): Promise<VectorDocument[]> => {
  const { sessionId, fileId, type } = filters
  let query = vectorDb.vectors.toCollection()

  if (type) {
    query = query.filter((v) => matchesVectorType(v.metadata.type, type))
  }
  if (sessionId) {
    query = query.filter((v) => v.metadata.sessionId === sessionId)
  }
  if (fileId) {
    query = query.filter((v) => v.metadata.fileId === fileId)
  }

  return query.toArray()
}

/**
 * Clears all vectors or vectors by type
 */
export const clearAllVectors = async (
  type?: VectorDocument["metadata"]["type"]
): Promise<number> => {
  if (type) {
    return deleteVectors({ type })
  }

  const count = await vectorDb.vectors.count()
  await fenceMessageVectors(
    (await vectorDb.messageState.toArray()).map((state) => state.messageId),
    "cleared"
  )
  await vectorDb.transaction(
    "rw",
    vectorDb.vectors,
    vectorDb.vectorStats,
    async () => {
      const count = await vectorDb.vectors.count()
      await vectorDb.vectors.clear()
      await vectorDb.vectorStats.put(emptyVectorStorageStats())
      announceVectorChange()
      return count
    }
  )

  // Clear indexes
  keywordIndexManager.clear()

  return count
}

/**
 * Makes room for a rebuild. File passages stay: they are the only copy of an
 * uploaded file's text, and each file replaces its own when it is re-embedded.
 */
export const clearVectorsForRebuild = async (): Promise<void> => {
  await deleteVectors({ type: "chat", rebuilding: true })
  await deleteVectors({ type: "webpage" })
}

/**
 * Removes duplicate vectors from the database
 * Keeps the oldest version of each duplicate
 */
export const removeDuplicateVectors = async (): Promise<{
  deleted: number
  kept: number
}> => {
  const uniqueKeys = new Set<string>()
  const duplicates: number[] = []
  let total = 0

  // A cursor, not toArray(): every row carries its vector, and holding them all
  // took 1.25 GB at 100k chunks for what needs only each row's key.
  await vectorDb.vectors.each((doc) => {
    total++
    if (!doc.id) return

    // Create a key for uniqueness
    // Same content in same session/file should be unique
    const key =
      doc.metadata.messageId !== undefined
        ? messageChunkIdentity(doc.metadata)
        : `${doc.content}:${doc.metadata.sessionId || ""}:${doc.metadata.fileId || ""}:${doc.metadata.url || ""}`

    if (uniqueKeys.has(key)) {
      duplicates.push(doc.id)
    } else {
      uniqueKeys.add(key)
    }
  })

  if (duplicates.length > 0) {
    const deleted = await deleteVectorIds(duplicates)
    removeVectorIdsFromIndexes(
      deleted.flatMap((doc) => (doc.id ? [doc.id] : []))
    )
  }

  return {
    deleted: duplicates.length,
    kept: total - duplicates.length
  }
}

/**
 * Read stored passages in document order, stopping at `maxTokens` or `limit`.
 *
 * One file is read through its index. This used to walk every stored vector,
 * embeddings included, once per file, and to ignore the token limit.
 */
export const getAllDocuments = async (params: {
  fileId?: string
  type: string
  maxTokens?: number
  /** Most passages to read. */
  limit?: number
}): Promise<{ documents: VectorDocument[]; tokenCount: number }> => {
  const { fileId, type, maxTokens = Infinity, limit = Infinity } = params
  const rows = fileId
    ? vectorDb.vectors.where("metadata.fileId").equals(fileId)
    : vectorDb.vectors.orderBy("metadata.timestamp")
  const documents: VectorDocument[] = []
  let tokenCount = 0
  await rows
    .until(() => tokenCount >= maxTokens || documents.length >= limit)
    .each((doc) => {
      if (!matchesVectorType(doc.metadata.type, type)) return
      documents.push(doc)
      tokenCount += estimateTokens(doc.content)
    })
  return { documents, tokenCount }
}

/** Shared by every file being indexed, so many at once stay under the busy limit. */
const bundledIndexingSlots = createLimiter(bundledConcurrency)

/**
 * Pairs each document with its embedding, in order. With the bundled model the
 * next few are embedded while the caller stores one; a server the user runs
 * still gets one request at a time, after the previous vector was stored.
 * Leaving the loop early cancels what is still running.
 */
function* embedInOrder<T extends { pageContent: string }>(
  documents: T[],
  bundled: boolean,
  signal?: AbortSignal
) {
  const stop = new AbortController()
  const running = signal ? anySignal([signal, stop.signal]) : stop.signal
  /**
   * The bundled model is named, so texts already in line never reach a server
   * when the user switches models midway. Storing them then fails, as before.
   */
  const embed = ({ pageContent }: T) =>
    bundled
      ? bundledIndexingSlots(
          () =>
            EmbeddingService.generate(pageContent, BUNDLED_MODEL, undefined, {
              signal: running,
              background: true
            }),
          running
        )
      : EmbeddingService.generate(
          pageContent,
          undefined,
          undefined,
          signal ? { signal } : {}
        )
  const window = () => (bundled ? bundledConcurrency() : 1)
  const ahead: { doc: T; embedding: ReturnType<typeof embed> }[] = []
  let started = 0
  try {
    while (started < documents.length || ahead.length) {
      signal?.throwIfAborted()
      while (started < documents.length && ahead.length < window()) {
        const doc = documents[started++]
        const embedding = embed(doc)
        /** Reported on its turn, which never comes after an earlier failure. */
        embedding.catch(() => undefined)
        ahead.push({ doc, embedding })
      }
      const next = ahead.shift()
      if (next) yield next
    }
  } finally {
    stop.abort()
  }
}

/**
 * Stores multiple documents in the vector database
 */
export const fromDocuments = async (
  documents: Array<{
    pageContent: string
    metadata: Omit<VectorDocument["metadata"], "timestamp" | "type"> & {
      type?: VectorDocument["metadata"]["type"]
      timestamp?: number
    }
  }>,
  fileId?: string,
  options: {
    signal?: AbortSignal
    strict?: boolean
    onStored?: (stored: number, total: number) => void
  } = {}
): Promise<number[]> => {
  const ids: number[] = []

  const bundled = (await readNativeIndexState()).mode === "bundled"

  // Store sequentially to ensure storage limits are respected incrementally
  // and to avoid overwhelming the DB/Index
  for (const { doc, embedding } of embedInOrder(
    documents,
    bundled,
    options.signal
  )) {
    try {
      const embeddingResult = await embedding
      options.signal?.throwIfAborted()

      if ("error" in embeddingResult) {
        logger.error(
          "Failed to generate embedding for document chunk",
          "fromDocuments",
          {
            error: embeddingResult.error
          }
        )
        if (options.strict) {
          throw createAppError(embeddingResult.error, { kind: "provider" })
        }
        continue
      }

      const metadata: VectorDocument["metadata"] = {
        ...doc.metadata,
        type: doc.metadata.type || "file",
        timestamp: doc.metadata.timestamp ?? Date.now(),
        fileId: fileId || doc.metadata.fileId,
        embeddingModel: embeddingResult.model,
        embeddingProviderId: embeddingResult.providerId,
        embeddingDim: embeddingResult.embedding.length
      }

      const id = await storeVector(
        doc.pageContent,
        embeddingResult.embedding,
        metadata
      )
      ids.push(id)
      options.onStored?.(ids.length, documents.length)
    } catch (error) {
      // A full store will refuse every chunk after this one, so going on would
      // only repeat the refusal and report it as many separate failures.
      if (
        options.signal?.aborted ||
        options.strict ||
        error instanceof VectorStorageFullError
      )
        throw error
      logger.error("Failed to store document chunk", "fromDocuments", { error })
    }
  }
  return ids
}

/**
 * Stores a chat message in the vector database
 */
export const storeChatMessage = async (
  content: string,
  metadata: {
    role: "user" | "assistant" | "system" | "tool"
    sessionId: string
    chatId?: string
    title?: string
    messageId?: number
  },
  signal?: AbortSignal
): Promise<number> => {
  try {
    signal?.throwIfAborted()
    const embeddingResult = await EmbeddingService.generate(
      content,
      undefined,
      undefined,
      { background: true, ...(signal ? { signal } : {}) }
    )

    if ("error" in embeddingResult) {
      logger.error(
        "Failed to generate embedding for chat message",
        "storeChatMessage",
        {
          error: embeddingResult.error
        }
      )
      return 0
    }

    signal?.throwIfAborted()
    return await storeVector(content, embeddingResult.embedding, {
      ...metadata,
      type: "chat",
      source: "chat",
      timestamp: Date.now(),
      embeddingModel: embeddingResult.model,
      embeddingProviderId: embeddingResult.providerId,
      embeddingDim: embeddingResult.embedding.length
    })
  } catch (error) {
    // A full store is a limit the user set, not a fault: chat is left
    // unindexed until there is room, and file uploads are what tell them.
    if (error instanceof VectorStorageFullError) {
      logger.warn(
        "Vector storage is full; chat message not indexed",
        "storeChatMessage"
      )
      return 0
    }
    logger.error("Failed to store chat message", "storeChatMessage", { error })
    return 0
  }
}
