import { normalizeEmbeddingModelName } from "@/lib/constants"
import { getEmbeddingConfig } from "@/lib/embeddings/config"
import { vectorDb } from "@/lib/embeddings/db"
import { keywordIndexManager } from "@/lib/embeddings/keyword-index"
import { BUNDLED_MODEL } from "@/lib/embeddings/native/constants"
import { readNativeIndexState } from "@/lib/embeddings/native/state"
import { deleteVectors } from "@/lib/embeddings/storage"
import { matchesVectorType } from "@/lib/embeddings/types"
import {
  encodeVectorDocument,
  type StoredVectorDocument
} from "@/lib/embeddings/vector-codec"
import {
  applyVectorStorageChanges,
  VECTOR_STORAGE_STATS_ID
} from "@/lib/embeddings/vector-storage-stats"
import { listIncompleteIngestionRuns } from "@/lib/repositories/ingestion-runs"
import { query } from "@/lib/sqlite/db"
import { generateEmbedding } from "@/protocol/embedding-client"
import {
  knowledgeDb,
  markKnowledgeFileEmbedded,
  removeKnowledgeFile
} from "./knowledge-sets"

const chunksFor = (id: string) =>
  vectorDb.vectors
    .where("metadata.fileId")
    .equals(id)
    .filter((doc) => matchesVectorType(doc.metadata.type, "file"))

/** File metadata can outlive the stored content, including after index cleanup.
 * Only readable document passages count toward a library entry. */
export const documentChunkCount = (id: string) =>
  chunksFor(id)
    .and((doc) => Boolean(doc.content.trim()))
    .count()

/** Key-only counts for the library list; no passage or embedding is loaded. */
export async function documentChunkCounts() {
  const counts = new Map<string, number>()
  const ids = await vectorDb.vectors.where("metadata.fileId").above("").keys()
  for (const id of ids)
    counts.set(String(id), (counts.get(String(id)) ?? 0) + 1)
  return counts
}

export type EmbeddingSpace = Pick<
  StoredVectorDocument["metadata"],
  "embeddingModel" | "embeddingProviderId" | "embeddingDim"
>

const sameSpace = (doc: EmbeddingSpace, current: EmbeddingSpace) =>
  (!doc.embeddingModel ||
    !current.embeddingModel ||
    normalizeEmbeddingModelName(doc.embeddingModel) ===
      normalizeEmbeddingModelName(current.embeddingModel)) &&
  (!doc.embeddingProviderId ||
    !current.embeddingProviderId ||
    doc.embeddingProviderId === current.embeddingProviderId) &&
  (!doc.embeddingDim ||
    !current.embeddingDim ||
    doc.embeddingDim === current.embeddingDim)

/**
 * Search only reads passages from the active embedding model, so a file
 * embedded by another model is stale. The caller passes the active space when
 * it can resolve one; otherwise the newest stored vector stands in for it.
 */
export async function outdatedDocuments(
  ids: string[],
  active?: EmbeddingSpace
) {
  const outdated = new Set<string>()
  const current =
    active ??
    (await vectorDb.vectors.orderBy("metadata.timestamp").last())?.metadata
  if (!current) return outdated
  for (const id of ids) {
    const first = await chunksFor(id).first()
    if (first && !sameSpace(first.metadata, current)) outdated.add(id)
  }
  return outdated
}

/** Latest automatic indexing failure per file, with its recorded reason. */
export async function listFailedIndexing() {
  const rows = await query(
    `SELECT r.fileId AS fileId, r.failure AS failure FROM ingestion_runs r
     WHERE r.autoEmbed = 1 AND r.status = 'completed' AND r.failure IS NOT NULL
       AND r.createdAt = (
         SELECT MAX(createdAt) FROM ingestion_runs WHERE fileId = r.fileId
       )`
  )
  const failures = new Map<string, string>()
  for (const row of rows)
    if (typeof row.fileId === "string")
      failures.set(
        row.fileId,
        typeof row.failure === "string" ? row.failure : ""
      )
  return failures
}

export const PREVIEW_LIMIT = 50000
const SEARCH_SCAN_LIMIT = 20000
const SEARCH_MATCH_LIMIT = 100

export async function documentPreview(id: string) {
  const parts: string[] = []
  let chars = 0
  await chunksFor(id)
    .until(() => chars >= PREVIEW_LIMIT)
    .each((doc) => {
      parts.push(doc.content)
      chars += doc.content.length
    })
  return parts.join("\n\n").slice(0, PREVIEW_LIMIT)
}

/**
 * Scan saved file text only. Never send library searches to an embedding
 * service. The scan is capped so long libraries stay responsive; `complete`
 * is false when a cap stopped it, so the list can say matches may be missing.
 */
export async function findDocuments(query: string, signal: AbortSignal) {
  const matches = new Map<string, string>()
  const term = query.trim().toLocaleLowerCase()
  if (!term) return { matches, complete: true }
  let scanned = 0
  await vectorDb.vectors
    .where("metadata.fileId")
    .above("")
    .until(
      () =>
        signal.aborted ||
        scanned >= SEARCH_SCAN_LIMIT ||
        matches.size >= SEARCH_MATCH_LIMIT
    )
    .each((doc) => {
      scanned += 1
      const id = doc.metadata.fileId
      if (
        !id ||
        matches.has(id) ||
        !matchesVectorType(doc.metadata.type, "file")
      )
        return
      const index = doc.content.toLocaleLowerCase().indexOf(term)
      if (index >= 0)
        matches.set(
          id,
          doc.content.slice(Math.max(0, index - 60), index + term.length + 90)
        )
    })
  return {
    matches,
    complete: scanned < SEARCH_SCAN_LIMIT && matches.size < SEARCH_MATCH_LIMIT
  }
}

export async function assertIdleFile(id: string) {
  if ((await listIncompleteIngestionRuns()).some((job) => job.fileId === id))
    throw new Error("Indexing in progress")
}

export async function removeDocument(id: string) {
  await assertIdleFile(id)
  await deleteVectors({ fileId: id, type: "file" })
  await removeKnowledgeFile(id)
}

/** Keep the previous index searchable until all replacements are ready. Preserve
 * the row ids used by saved citations, page numbers and the original chunks. */
export async function reindexDocument(
  id: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal
) {
  await assertIdleFile(id)
  const previous = await chunksFor(id).toArray()
  if (!previous.length || !(await knowledgeDb.knowledgeFiles.get(id)))
    throw new Error("Missing document")
  const config = await getEmbeddingConfig()
  const replacement: StoredVectorDocument[] = []
  onProgress(0, previous.length)
  for (const doc of previous) {
    signal?.throwIfAborted()
    const result = await generateEmbedding(doc.content)
    if ("error" in result) throw new Error(result.error)
    const { embedding, model, providerId } = result
    const first = replacement[0]?.metadata
    if (
      !embedding.length ||
      !embedding.every(Number.isFinite) ||
      (first &&
        (model !== first.embeddingModel ||
          providerId !== first.embeddingProviderId ||
          embedding.length !== first.embeddingDim))
    )
      throw new Error("Embedding selection changed")
    replacement.push(
      encodeVectorDocument({
        id: doc.id,
        content: doc.content,
        embedding,
        metadata: {
          ...doc.metadata,
          embeddingModel: model,
          embeddingProviderId: providerId,
          embeddingDim: embedding.length,
          timestamp: Date.now()
        }
      })
    )
    onProgress(replacement.length, previous.length)
  }
  await vectorDb.transaction(
    "rw",
    [vectorDb.vectors, vectorDb.vectorStats, vectorDb.embeddingState],
    async () => {
      const state = await readNativeIndexState()
      if (
        state.migration !== "idle" ||
        (state.mode === "bundled") !==
          (replacement[0].metadata.embeddingModel === BUNDLED_MODEL)
      )
        throw new Error("Index is changing")
      const current = await chunksFor(id).toArray()
      if (
        current.length !== previous.length ||
        current.some(
          (doc, i) =>
            doc.id !== previous[i].id ||
            doc.content !== previous[i].content ||
            doc.metadata.timestamp !== previous[i].metadata.timestamp
        )
      )
        throw new Error("Document changed")
      await vectorDb.vectors.bulkPut(replacement)
      await applyVectorStorageChanges(
        vectorDb.vectorStats,
        previous.map((before, i) => ({ before, after: replacement[i] }))
      )
      const stats = await vectorDb.vectorStats.get(VECTOR_STORAGE_STATS_ID)
      if (
        config.maxStorageSize > 0 &&
        (stats?.totalBytes ?? 0) > config.maxStorageSize * 1024 * 1024
      )
        throw new Error("Storage full")
    }
  )
  keywordIndexManager.clear()
  await markKnowledgeFileEmbedded(id)
}
