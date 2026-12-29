import type {
  ContextFileInput,
  ContextSelection,
  PageDocument,
  RetrievalPolicy
} from "@ollama-client/contracts/context"
import { browser } from "@/lib/browser-api"
import { vectorDb } from "@/lib/embeddings/db"
import { messageRevision } from "@/lib/embeddings/message-revisions"
import { createAppError } from "@/lib/error-utils"
import { isImageFile } from "@/lib/image-utils"
import { identifyPage } from "@/lib/page-identity"
import {
  getFileMetadataByMessageIds,
  getMessage
} from "@/lib/repositories/chat-history"
import { isImportedMessage } from "@/lib/repositories/imported-chats"
import { getContextReceiptForMessage } from "@/lib/repositories/turn-runs"
import { readTabContent } from "@/lib/tools/internal/tab-utils"
import type { BuildRagContextOptions } from "./build-context"
import { readChatContextSwitch } from "./chat-context-switches"
import { isUsedPageStopped, pagesStillOpen } from "./chat-pages"
import { currentRetrievalPolicy, searchableFiles } from "./retrieval-policy"

const pageRevision = (content: string, url: string) =>
  messageRevision({ content, role: url })

/** Keep only hashed page identity and file ids beside the source receipt. */
export const captureContextSelection = async (
  options: BuildRagContextOptions,
  policy: RetrievalPolicy,
  pages: PageDocument[] = options.hasTabContext ? options.tabDocuments : []
): Promise<ContextSelection> => {
  const tabs: ContextSelection["tabs"] = []
  for (const doc of pages) {
    options.signal?.throwIfAborted()
    const tabId = Number(doc.id)
    const tab =
      Number.isInteger(tabId) && browser.tabs?.get
        ? await Promise.resolve(browser.tabs.get(tabId)).catch(() => undefined)
        : undefined
    tabs.push({
      id: doc.id,
      title: doc.title,
      revision: await pageRevision(doc.content, tab?.url ?? ""),
      ...(doc.page ? { page: doc.page } : {})
    })
  }
  return {
    policy,
    hasTabContext: options.hasTabContext,
    tabs,
    maxTabContextChars: options.maxTabContextChars,
    maxRagContextChars: options.maxRagContextChars
  }
}

const unavailable = (): never => {
  throw createAppError(
    "The original sources are unavailable or have changed. Would you like to send a new message using the current context?",
    {
      kind: "validation",
      code: "OLC-RESOURCE-NOT-FOUND",
      messageKey: "chat.errors.replay_context_unavailable",
      userMessage:
        "The original sources are unavailable or have changed. Would you like to send a new message using the current context?"
    }
  )
}

/**
 * A turn recorded before selections existed may still be replayed when its
 * receipt proves it used no sources and it carried no attachments. An imported
 * message never had sources here. Without a receipt nothing else proves that,
 * so the caller must ask instead.
 */
const textOnlyReplay = async (
  options: BuildRagContextOptions,
  receipt: Awaited<ReturnType<typeof getContextReceiptForMessage>>
): Promise<BuildRagContextOptions> => {
  const messageId = options.replayOfUserMessageId!
  const usedNoSources = receipt
    ? receipt.sources.length === 0 &&
      receipt.prompt.tabContextLength === 0 &&
      receipt.prompt.ragContextLength === 0
    : await isImportedMessage(messageId)
  if (
    !usedNoSources ||
    (await getFileMetadataByMessageIds([messageId])).length > 0
  )
    return unavailable()
  return {
    ...options,
    files: [],
    hasTabContext: false,
    tabDocuments: [],
    contextText: "",
    memoryEnabled: false,
    retrievalPolicy: {
      memoryEnabled: false,
      ragEnabled: false,
      groundedOnlyMode: false,
      fileIds: []
    }
  }
}

/** The page's text now, if neither it nor its address changed since. */
const readUnchangedPage = async (
  page: ContextSelection["tabs"][number],
  signal?: AbortSignal
): Promise<PageDocument | undefined> => {
  const tabId = Number(page.id)
  if (!Number.isInteger(tabId)) return undefined
  try {
    const tab = await browser.tabs.get(tabId)
    const result = await readTabContent(tabId, { force: true })
    signal?.throwIfAborted()
    if (
      result.success === false ||
      !result.html ||
      (await pageRevision(result.html, tab.url ?? "")) !== page.revision
    )
      return undefined
    return {
      id: page.id,
      title: page.title,
      content: result.html,
      ...(page.page ? { page: page.page } : {})
    }
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

/** An attached file as its stored passages, for when a search finds nothing. */
const storedFile = async (
  fileId: string,
  fileName = fileId
): Promise<ContextFileInput> => {
  const chunks = await vectorDb.vectors
    .where("metadata.fileId")
    .equals(fileId)
    .sortBy("metadata.chunkIndex")
  const byPage = new Map<number, string[]>()
  for (const chunk of chunks) {
    const page = chunk.metadata.page
    if (page === undefined) break
    const excerpts = byPage.get(page) ?? []
    excerpts.push(chunk.content)
    byPage.set(page, excerpts)
  }
  const pages =
    chunks.length && chunks.every((chunk) => chunk.metadata.page !== undefined)
      ? Array.from(byPage, ([pageNumber, excerpts]) => ({
          pageNumber,
          text: excerpts.join("\n\n")
        }))
      : undefined
  return {
    text: pages ? "" : chunks.map((chunk) => chunk.content).join("\n\n"),
    pages,
    metadata: { fileId, fileName: chunks[0]?.metadata.title ?? fileName }
  }
}

/**
 * Chosen pages an edited message can still use. One saved before pages were
 * marked can only be recognized by its text.
 */
const pagesForEdit = async (
  selection: ContextSelection,
  sessionId: string,
  signal?: AbortSignal
): Promise<PageDocument[]> => {
  const marked = selection.tabs.filter((chosen) => chosen.page)
  const read = await pagesStillOpen(marked, sessionId, signal)
  const readable = (await read?.()) ?? []
  for (const chosen of selection.tabs) {
    signal?.throwIfAborted()
    if (chosen.page) continue
    const tab = await browser.tabs.get(Number(chosen.id)).catch(() => undefined)
    if (!tab?.url) continue
    const page = {
      ...chosen,
      page: await identifyPage(sessionId, { url: tab.url, title: tab.title })
    }
    if (!(await pagesStillOpen([page], sessionId, signal))) continue
    const unchanged = await readUnchangedPage(page, signal)
    if (unchanged) readable.push(unchanged)
  }
  return readable
}

/**
 * An edited message is a new question in the scope of the one it replaces, so
 * it is searched for afresh. Nothing in that scope is required: what is gone
 * or switched off since is left out.
 */
const editedContext = async (
  options: BuildRagContextOptions,
  editedFromMessageId: number,
  chatId?: string
): Promise<BuildRagContextOptions> => {
  const { signal } = options
  const attached = new Map(
    (await getFileMetadataByMessageIds([options.replayOfUserMessageId!]))
      .filter((file) => !isImageFile(file))
      .map((file) => [file.fileId, file.fileName])
  )
  const files = await Promise.all(
    (await searchableFiles([...attached.keys()])).map((fileId) =>
      storedFile(fileId, attached.get(fileId))
    )
  )
  const question = {
    ...options,
    files,
    hasTabContext: false,
    tabDocuments: [],
    contextText: ""
  }
  const selection = (await getContextReceiptForMessage(editedFromMessageId))
    ?.selection
  const policy = await currentRetrievalPolicy(selection?.policy, signal, chatId)
  if (!selection || !policy) return question
  const sessionId = policy.sessionId ?? chatId
  const tabDocuments =
    selection.hasTabContext && sessionId
      ? await pagesForEdit(selection, sessionId, signal)
      : []
  return {
    ...question,
    hasTabContext: tabDocuments.length > 0,
    tabDocuments,
    contextText: tabDocuments.map((doc) => doc.content).join("\n\n---\n\n"),
    groundedOnlyMode: policy.groundedOnlyMode,
    memoryEnabled: policy.memoryEnabled,
    retrievalPolicy: {
      ...policy,
      fileIds: await searchableFiles(policy.fileIds)
    }
  }
}

/** Restore the recorded scope from canonical rows, or ask before changing evidence. */
export const restoreReplayContext = async (
  options: BuildRagContextOptions,
  /** The chat being replayed, whose switches decide what may be restored. */
  sessionId?: string
): Promise<BuildRagContextOptions> => {
  if (options.replayOfUserMessageId === undefined) return options
  options.signal?.throwIfAborted()
  if (options.editedFromMessageId !== undefined)
    return editedContext(options, options.editedFromMessageId, sessionId)
  const receipt = await getContextReceiptForMessage(
    options.replayOfUserMessageId
  )
  const selection = receipt?.selection
  if (!selection) return textOnlyReplay(options, receipt)
  const policy = await currentRetrievalPolicy(
    selection.policy,
    options.signal,
    sessionId
  )
  if (
    !policy ||
    (selection.policy.memoryEnabled && !policy.memoryEnabled) ||
    (selection.policy.ragEnabled && !policy.ragEnabled) ||
    policy.fileIds.length !== selection.policy.fileIds.length
  )
    return unavailable()
  /** Pages are read again only while the chat still allows page access. */
  if (
    selection.hasTabContext &&
    !(await readChatContextSwitch(sessionId, "tabs"))
  )
    return unavailable()
  const chatId = policy.sessionId ?? sessionId
  const tabDocuments: BuildRagContextOptions["tabDocuments"] = []
  /** Pages carried over from earlier messages are looked up again, like new. */
  for (const page of selection.hasTabContext ? selection.tabs : []) {
    options.signal?.throwIfAborted()
    if (chatId && (await isUsedPageStopped(page, chatId))) return unavailable()
    const unchanged = await readUnchangedPage(page, options.signal)
    if (!unchanged) return unavailable()
    tabDocuments.push(unchanged)
  }
  if (selection.hasTabContext && !tabDocuments.length) return unavailable()
  for (const source of receipt!.sources.filter(
    (source) => source.source === "memory"
  )) {
    options.signal?.throwIfAborted()
    if (typeof source.id !== "number") return unavailable()
    const chunk = await vectorDb.vectors.get(source.id)
    if (
      !chunk ||
      chunk.metadata.type !== "chat" ||
      !chunk.content.startsWith(source.excerpt)
    )
      return unavailable()
    if (chunk.metadata.messageId !== undefined) {
      const message = await getMessage(chunk.metadata.messageId)
      if (
        !message ||
        !chunk.metadata.messageRevision ||
        (await messageRevision(message)) !== chunk.metadata.messageRevision
      )
        return unavailable()
    }
  }
  const files = []
  /** Files from earlier messages stay a search scope, as in the original turn. */
  const attached = new Set(
    (await getFileMetadataByMessageIds([options.replayOfUserMessageId])).map(
      (file) => file.fileId
    )
  )
  for (const fileId of policy.fileIds) {
    options.signal?.throwIfAborted()
    const query = vectorDb.vectors.where("metadata.fileId").equals(fileId)
    if (!(await query.count())) return unavailable()
    for (const source of receipt!.sources.filter(
      (source) => source.fileId === fileId && typeof source.id === "number"
    )) {
      const chunk = await vectorDb.vectors.get(source.id as number)
      if (
        !chunk ||
        chunk.metadata.fileId !== fileId ||
        (source.page !== undefined && chunk.metadata.page !== source.page) ||
        !chunk.content.startsWith(source.excerpt)
      )
        return unavailable()
    }
    // Knowledge sets never implied a full-file fallback in the original turn.
    if (!policy.knowledgeSetId && attached.has(fileId))
      files.push(await storedFile(fileId))
  }
  return {
    ...options,
    files,
    hasTabContext: selection.hasTabContext,
    tabDocuments,
    contextText: tabDocuments.map((doc) => doc.content).join("\n\n---\n\n"),
    groundedOnlyMode: policy.groundedOnlyMode,
    memoryEnabled: policy.memoryEnabled,
    maxTabContextChars: selection.maxTabContextChars,
    maxRagContextChars: selection.maxRagContextChars,
    retrievalPolicy: policy
  }
}
