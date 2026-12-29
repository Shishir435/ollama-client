import type {
  ContextFileInput,
  RetrievalPolicy
} from "@ollama-client/contracts/context"
import { vectorDb } from "@/lib/embeddings/db"
import {
  DEFAULT_KNOWLEDGE_SET_ID,
  getActiveKnowledgeSet,
  getKnowledgeSetFileIds
} from "@/lib/knowledge/knowledge-sets"
import { getAttachedFileIds } from "@/lib/repositories/chat-history"
import { listIncompleteIngestionRuns } from "@/lib/repositories/ingestion-runs"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { workspaceFor } from "@/lib/workspaces/catalog"
import type { ChatMessage } from "@/types"
import { readChatContextSwitch } from "./chat-context-switches"

type ChatSoFar = Pick<ChatMessage, "id" | "attachments">[]

/** The latest saved message, where the branch being continued ends. */
export const savedLeafId = (
  messages: Pick<ChatMessage, "id">[]
): number | undefined =>
  messages
    .map((message) => message.id)
    .filter((id) => typeof id === "number")
    .at(-1)

/**
 * Leaves out a deleted file, or one never indexed: it has no passages, and a
 * search would only send the question to the embedding model for nothing.
 */
export const searchableFiles = async (fileIds: string[]): Promise<string[]> => {
  if (!fileIds.length) return []
  const indexing = new Set(
    (await listIncompleteIngestionRuns()).map((run) => run.fileId)
  )
  const searchable = await Promise.all(
    fileIds.map(
      async (fileId) =>
        indexing.has(fileId) ||
        (await vectorDb.vectors
          .where("metadata.fileId")
          .equals(fileId)
          .count()) > 0
    )
  )
  return fileIds.filter((_, index) => searchable[index])
}

/**
 * Files attached to earlier messages of this chat that can still be searched.
 * The saved branch is read as well, since a reopened chat holds only its latest
 * messages.
 */
const searchableChatFiles = async (
  messages: ChatSoFar,
  sessionId?: string
): Promise<string[]> => {
  const leafId = savedLeafId(messages)
  const saved =
    sessionId && leafId !== undefined
      ? await getAttachedFileIds(sessionId, leafId)
      : []
  const loaded = messages.flatMap((message) =>
    (message.attachments ?? []).map((file) => file.fileId)
  )
  return searchableFiles([...new Set([...saved, ...loaded])])
}

/** Resolve scope once in the background; an empty selection never means all files. */
export const resolveRetrievalPolicy = async (input: {
  /** The chat whose own knowledge switch decides; absent reads the device default. */
  sessionId?: string
  memoryEnabled: boolean
  groundedOnlyMode: boolean
  files?: ContextFileInput[]
  /** The chat so far. Its files stay in scope when this turn brings none. */
  messages?: ChatSoFar
  signal?: AbortSignal
}): Promise<RetrievalPolicy> => {
  input.signal?.throwIfAborted()
  const workspace = await workspaceFor(input.sessionId)
  const ragEnabled = await readChatContextSwitch(input.sessionId, "knowledge")
  const memoryEnabled =
    !workspace &&
    input.memoryEnabled &&
    (await readSetting(SETTINGS.MEMORY_ENABLED))
  const set =
    input.files?.length || !ragEnabled || workspace
      ? undefined
      : await getActiveKnowledgeSet()
  const knowledgeSetId =
    input.files?.length || set?.id === DEFAULT_KNOWLEDGE_SET_ID
      ? undefined
      : ragEnabled
        ? (workspace?.knowledgeSetId ?? set?.id)
        : undefined
  const fileIds = input.files?.length
    ? await searchableFiles(
        input.files.flatMap((file) =>
          file.metadata.fileId ? [file.metadata.fileId] : []
        )
      )
    : knowledgeSetId
      ? await getKnowledgeSetFileIds(knowledgeSetId)
      : ragEnabled
        ? await searchableChatFiles(input.messages ?? [], input.sessionId)
        : []
  input.signal?.throwIfAborted()
  return {
    memoryEnabled,
    ragEnabled,
    groundedOnlyMode: input.groundedOnlyMode,
    fileIds: [...new Set(fileIds)],
    ...(knowledgeSetId ? { knowledgeSetId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {})
  }
}

/** A chat with files or a knowledge set to answer from needs no page beside it. */
export const hasOwnSources = (policy: RetrievalPolicy | undefined): boolean =>
  Boolean(policy?.fileIds.length || policy?.knowledgeSetId)

/** Re-check opt-outs and set membership at execution; later settings cannot widen scope. */
export const currentRetrievalPolicy = async (
  policy: RetrievalPolicy | undefined,
  signal?: AbortSignal,
  /**
   * The chat a policy without its own binding belongs to: a receipt stored
   * before policies named their chat must still answer to that chat's switch.
   */
  sessionId?: string
): Promise<RetrievalPolicy | undefined> => {
  signal?.throwIfAborted()
  if (!policy) return undefined
  const workspace = await workspaceFor(policy.sessionId ?? sessionId)
  const ragEnabled =
    policy.ragEnabled &&
    (!workspace ||
      !policy.knowledgeSetId ||
      workspace.knowledgeSetId === policy.knowledgeSetId) &&
    (await readChatContextSwitch(policy.sessionId ?? sessionId, "knowledge"))
  const memoryEnabled =
    !workspace &&
    policy.memoryEnabled &&
    (await readSetting(SETTINGS.MEMORY_ENABLED))
  const members = policy.knowledgeSetId
    ? new Set(await getKnowledgeSetFileIds(policy.knowledgeSetId))
    : undefined
  signal?.throwIfAborted()
  return {
    ...policy,
    ragEnabled,
    memoryEnabled,
    fileIds: members
      ? policy.fileIds.filter((id) => members.has(id))
      : policy.fileIds
  }
}

export const retrievalToolAllowed = (
  name: string,
  policy?: RetrievalPolicy
): boolean => {
  if (name !== "rag_search" && name !== "file_search") return true
  if (!policy?.ragEnabled || policy.groundedOnlyMode) return false
  return name === "rag_search"
    ? policy.memoryEnabled
    : policy.fileIds.length > 0
}
