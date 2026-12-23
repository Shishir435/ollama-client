import type {
  ContextSelection,
  PageDocument,
  RetrievalPolicy
} from "@ollama-client/contracts/context"
import { browser } from "@/lib/browser-api"
import { vectorDb } from "@/lib/embeddings/db"
import { messageRevision } from "@/lib/embeddings/message-revisions"
import { createAppError } from "@/lib/error-utils"
import {
  getFileMetadataByMessageIds,
  getMessage
} from "@/lib/repositories/chat-history"
import { getContextReceiptForMessage } from "@/lib/repositories/turn-runs"
import {
  readTabContent,
  requestPageContentWithRecovery
} from "@/lib/tools/internal/tab-utils"
import type { BuildRagContextOptions } from "./build-context"
import { readChatContextSwitch } from "./chat-context-switches"
import { currentRetrievalPolicy } from "./retrieval-policy"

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
 * receipt proves it used no sources and it carried no attachments. Without a
 * receipt nothing proves that, so the caller must ask instead.
 */
const textOnlyReplay = async (
  options: BuildRagContextOptions,
  receipt: Awaited<ReturnType<typeof getContextReceiptForMessage>>
): Promise<BuildRagContextOptions> => {
  if (
    !receipt ||
    receipt.sources.length > 0 ||
    receipt.prompt.tabContextLength > 0 ||
    receipt.prompt.ragContextLength > 0 ||
    (await getFileMetadataByMessageIds([options.replayOfUserMessageId!])).length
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

/** Restore the recorded scope from canonical rows, or ask before changing evidence. */
export const restoreReplayContext = async (
  options: BuildRagContextOptions,
  /** The chat being replayed, whose switches decide what may be restored. */
  sessionId?: string
): Promise<BuildRagContextOptions> => {
  if (options.replayOfUserMessageId === undefined) return options
  options.signal?.throwIfAborted()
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
    (selection.hasTabContext || selection.tabs.length > 0) &&
    !(await readChatContextSwitch(sessionId, "tabs"))
  )
    return unavailable()
  const tabDocuments: BuildRagContextOptions["tabDocuments"] = []
  for (const page of selection.tabs) {
    options.signal?.throwIfAborted()
    const tabId = Number(page.id)
    if (!Number.isInteger(tabId)) return unavailable()
    try {
      const tab = await browser.tabs.get(tabId)
      /** Read as the turn read it, or the same page would look changed. */
      const result = selection.hasTabContext
        ? await readTabContent(tabId, { force: true })
        : await requestPageContentWithRecovery(tabId, "read", {
            alreadyScrolled: true,
            ...(options.signal ? { signal: options.signal } : {})
          })
      options.signal?.throwIfAborted()
      if (
        result.success === false ||
        !result.html ||
        (await pageRevision(result.html, tab.url ?? "")) !== page.revision
      )
        return unavailable()
      tabDocuments.push({
        id: page.id,
        title: page.title,
        content: result.html,
        ...(page.page ? { page: page.page } : {})
      })
    } catch {
      options.signal?.throwIfAborted()
      return unavailable()
    }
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
    if (!policy.knowledgeSetId && attached.has(fileId)) {
      const chunks = await query.sortBy("metadata.chunkIndex")
      const byPage = new Map<number, string[]>()
      for (const chunk of chunks) {
        const page = chunk.metadata.page
        if (page === undefined) break
        const excerpts = byPage.get(page) ?? []
        excerpts.push(chunk.content)
        byPage.set(page, excerpts)
      }
      const pages = chunks.every((chunk) => chunk.metadata.page !== undefined)
        ? Array.from(byPage, ([pageNumber, excerpts]) => ({
            pageNumber,
            text: excerpts.join("\n\n")
          }))
        : undefined
      files.push({
        text: pages ? "" : chunks.map((chunk) => chunk.content).join("\n\n"),
        pages,
        metadata: { fileId, fileName: chunks[0].metadata.title ?? fileId }
      })
    }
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
