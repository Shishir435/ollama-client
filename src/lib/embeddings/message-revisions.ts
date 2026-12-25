import { isTemporaryChatId, isTemporaryRowId } from "@/lib/temporary-chat"
import { type MessageFenceReason, vectorDb } from "./db"
import type { VectorDocument } from "./types"
import { applyVectorStorageChanges } from "./vector-storage-stats"

/** The same chunk in the same vector space is one idempotent write. */
export const messageChunkIdentity = (
  metadata: VectorDocument["metadata"]
): string =>
  JSON.stringify([
    metadata.sessionId,
    metadata.messageId,
    metadata.messageRevision,
    metadata.chunkIndex ?? 0,
    metadata.embeddingProviderId,
    metadata.embeddingModel,
    metadata.embeddingDim
  ])

/** Content hashes stay local and distinguish edits without retaining another message copy. */
export const messageRevision = async (message: {
  content: string
  role: string
  timestamp?: number
  sessionId?: string
}): Promise<string> => {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      message.sessionId,
      message.timestamp,
      message.role,
      message.content
    ])
  )
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("")
}

/** Fences that drop derived memory while the message itself stays. */
const onlyDerived = (reason?: MessageFenceReason): boolean =>
  reason === "cleared" || reason === "rebuilding"

/** Leave out messages whose memory the user cleared. */
export const withoutClearedMessages = async (
  messageIds: number[]
): Promise<number[]> => {
  const states = await vectorDb.messageState.bulkGet(messageIds)
  return messageIds.filter(
    (_, index) =>
      !(states[index]?.deleted && states[index].reason === "cleared")
  )
}

/** The user asked for everything back, so cleared messages may be indexed again. */
export const reopenClearedMessages = async (): Promise<void> => {
  await vectorDb.messageState
    .filter((state) => state.deleted && state.reason === "cleared")
    .modify({ reason: "rebuilding" })
}

/** Fence before changing SQLite; late embedding responses fail inside their Dexie write. */
export const fenceMessageVectors = async (
  messageIds: number[],
  reason: MessageFenceReason = "deleted"
): Promise<Map<number, string>> => {
  /** A temporary chat has no vectors, and its ids and hashes stay out of this store. */
  const tokens = new Map(
    messageIds
      .filter((id) => !isTemporaryRowId(id))
      .map((id) => [id, crypto.randomUUID()])
  )
  if (tokens.size === 0) return tokens
  await vectorDb.transaction(
    "rw",
    vectorDb.messageState,
    vectorDb.vectors,
    vectorDb.vectorStats,
    async () => {
      const removed: VectorDocument[] = []
      for (const [messageId, token] of tokens) {
        const current = await vectorDb.messageState.get(messageId)
        // Clearing derived memory must never weaken a canonical deletion fence.
        if (
          onlyDerived(reason) &&
          current?.deleted &&
          !onlyDerived(current.reason)
        )
          continue
        await vectorDb.messageState.put({
          messageId,
          token,
          revision: "",
          deleted: true,
          reason
        })
        const vectors = await vectorDb.vectors
          .where("metadata.messageId")
          .equals(messageId)
          .toArray()
        removed.push(...vectors)
        await vectorDb.vectors.bulkDelete(
          vectors.flatMap((vector) =>
            vector.id === undefined ? [] : [vector.id]
          )
        )
      }
      await applyVectorStorageChanges(
        vectorDb.vectorStats,
        removed.map((before) => ({ before }))
      )
    }
  )
  return tokens
}

/** Fence the session before enumerating ids, covering concurrent new messages too. */
export const fenceSessionVectors = async (sessionId: string): Promise<void> => {
  if (isTemporaryChatId(sessionId)) return
  await vectorDb.deletedSessions.put({ sessionId })
  const vectors = await vectorDb.vectors
    .where("metadata.sessionId")
    .equals(sessionId)
    .filter((doc) => doc.metadata.type === "chat")
    .toArray()
  await fenceMessageVectors(
    vectors.flatMap((doc) =>
      doc.metadata.messageId !== undefined ? [doc.metadata.messageId] : []
    )
  )
  await vectorDb.transaction(
    "rw",
    vectorDb.vectors,
    vectorDb.vectorStats,
    async () => {
      const remaining = await vectorDb.vectors
        .where("metadata.sessionId")
        .equals(sessionId)
        .filter((doc) => doc.metadata.type === "chat")
        .toArray()
      await vectorDb.vectors.bulkDelete(
        remaining.flatMap((vector) =>
          vector.id === undefined ? [] : [vector.id]
        )
      )
      await applyVectorStorageChanges(
        vectorDb.vectorStats,
        remaining.map((before) => ({ before }))
      )
    }
  )
}

/** Explicitly creating/importing a session permits new indexing in that session. */
export const permitSessionVectors = async (
  sessionId: string
): Promise<void> => {
  if (isTemporaryChatId(sessionId)) return
  await vectorDb.deletedSessions.delete(sessionId)
}

/** Only the mutation that installed a fence may reopen it for the new revision. */
export const activateMessageRevision = async (
  messageId: number,
  revision: string,
  token?: string
): Promise<boolean> => {
  if (isTemporaryRowId(messageId)) return false
  return vectorDb.transaction(
    "rw",
    vectorDb.messageState,
    vectorDb.vectors,
    vectorDb.vectorStats,
    async () => {
      const current = await vectorDb.messageState.get(messageId)
      if (
        current &&
        (token
          ? current.token !== token
          : current.deleted || current.revision !== revision)
      )
        return false
      if (!current || current.revision !== revision) {
        const removed = await vectorDb.vectors
          .where("metadata.messageId")
          .equals(messageId)
          .toArray()
        await vectorDb.vectors.bulkDelete(
          removed.flatMap((vector) =>
            vector.id === undefined ? [] : [vector.id]
          )
        )
        await applyVectorStorageChanges(
          vectorDb.vectorStats,
          removed.map((before) => ({ before }))
        )
      }
      await vectorDb.messageState.put({
        messageId,
        token: current?.token ?? crypto.randomUUID(),
        revision,
        deleted: false
      })
      return true
    }
  )
}
