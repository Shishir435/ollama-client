import { logger } from "@/lib/logger"
import {
  addImportedChats,
  listSessionIds
} from "@/lib/repositories/imported-chats"
import { flushSave } from "@/lib/sqlite/db"
import { buildChat, noPlaceholders, type PlaceholderCounts } from "./build-chat"
import { isChatGptChat, readChatGptChat } from "./chatgpt"
import type { ChatFilePart } from "./open-file"
import { isOpenWebUiChat, readOpenWebUiChat } from "./open-webui"
import { splitJson } from "./split-json"
import {
  ChatImportError,
  type ChatImportSource,
  type ChatImportText,
  type ImportedChat,
  PLACEHOLDER_KINDS,
  type SkipReason
} from "./types"

export interface ChatImportCounts {
  source?: ChatImportSource
  chats: number
  messages: number
  /** Chats already in the history, or repeated in the file. */
  duplicates: number
  skipped: Record<SkipReason, number>
  placeholders: PlaceholderCounts
}

export interface ChatImportOptions {
  text: ChatImportText
  signal: AbortSignal
  /** From 0 to 1. */
  onProgress?: (fraction: number) => void
}

type ReadChat =
  | {
      source: ChatImportSource
      chat: ImportedChat
      placeholders: PlaceholderCounts
    }
  | { source?: ChatImportSource; skipped: SkipReason }

const emptyCounts = (): ChatImportCounts => ({
  chats: 0,
  messages: 0,
  duplicates: 0,
  skipped: { broken: 0, empty: 0, too_large: 0, not_chat: 0, not_saved: 0 },
  placeholders: noPlaceholders()
})

/**
 * The same chat always gets the same id, which is what keeps a second import
 * from adding it again. Shaped as a UUID like every other session id; the
 * file's own id never reaches the database.
 */
const chatId = async (
  source: ChatImportSource,
  identity: string
): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${source}\n${identity}`)
    )
  ).slice(0, 16)
  digest[6] = (digest[6] & 0x0f) | 0x80
  digest[8] = (digest[8] & 0x3f) | 0x80
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5")
}

const readChat = async (
  value: unknown,
  text: ChatImportText
): Promise<ReadChat> => {
  if (typeof value !== "object" || value === null)
    return { skipped: "not_chat" }
  const source: ChatImportSource | undefined = isChatGptChat(value)
    ? "chatgpt"
    : isOpenWebUiChat(value)
      ? "open-webui"
      : undefined
  /** Exports also list folders and leave `{}` where a chat was removed. */
  if (!source) return { skipped: "not_chat" }
  const exported =
    source === "chatgpt" ? readChatGptChat(value) : readOpenWebUiChat(value)
  if (typeof exported === "string") return { source, skipped: exported }
  const built = buildChat(exported, text)
  if (!built) return { source, skipped: "empty" }
  /**
   * A chat saved without an id is told apart by what it holds: two can differ
   * only in their title, creation date, branches, thinking or files. The open
   * branch and the last change are left out, because they move on while the chat
   * stays the same one.
   */
  const identity = exported.sourceId
    ? `id:${exported.sourceId}`
    : `text:${JSON.stringify([exported.title, exported.createdAt, exported.drafts])}`
  return {
    source,
    chat: { ...built.chat, id: await chatId(source, identity) },
    placeholders: built.placeholders
  }
}

/** Lets the page paint and take clicks; timers are throttled in a hidden tab. */
const yieldToPage = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })

const BUSY_MS = 16

async function* readChats(
  parts: ChatFilePart[],
  { text, signal, onProgress }: ChatImportOptions
): AsyncGenerator<ReadChat> {
  let lastPause = performance.now()
  for (const [index, part] of parts.entries()) {
    const bytes = async function* () {
      for await (const chunk of part(signal)) {
        yield chunk.bytes
        onProgress?.((index + chunk.fraction) / parts.length)
      }
    }
    for await (const piece of splitJson(bytes())) {
      if (performance.now() - lastPause > BUSY_MS) {
        await yieldToPage()
        lastPause = performance.now()
      }
      signal.throwIfAborted()
      if ("error" in piece) {
        yield { skipped: piece.error }
        continue
      }
      let value: unknown
      try {
        value = JSON.parse(piece.text)
      } catch {
        yield { skipped: "broken" }
        continue
      }
      /** Some tools wrap the list in an object. */
      const wrapped =
        typeof value === "object" && value !== null && "conversations" in value
          ? value.conversations
          : undefined
      for (const entry of Array.isArray(wrapped) ? wrapped : [value]) {
        signal.throwIfAborted()
        let read: ReadChat
        try {
          read = await readChat(entry, text)
        } catch (error) {
          logger.warn("A chat could not be read", "ChatImport", {
            name: error instanceof Error ? error.name : typeof error
          })
          read = { skipped: "broken" }
        }
        yield read
      }
    }
  }
}

const countChat = (
  counts: ChatImportCounts,
  chat: ImportedChat,
  placeholders: PlaceholderCounts
): void => {
  counts.chats += 1
  counts.messages += chat.messages.length
  for (const kind of PLACEHOLDER_KINDS)
    counts.placeholders[kind] += placeholders[kind]
}

/** Read the whole file and say what an import would add. Writes nothing. */
export const scanChatExport = async (
  parts: ChatFilePart[],
  options: ChatImportOptions
): Promise<ChatImportCounts> => {
  const counts = emptyCounts()
  const known = await listSessionIds()
  for await (const read of readChats(parts, options)) {
    counts.source ??= read.source
    if ("skipped" in read) counts.skipped[read.skipped] += 1
    else if (known.has(read.chat.id)) counts.duplicates += 1
    else {
      known.add(read.chat.id)
      countChat(counts, read.chat, read.placeholders)
    }
  }
  /** Valid JSON, but from some other program. */
  const { not_chat, broken, too_large } = counts.skipped
  if (!counts.source && not_chat > 0 && broken + too_large === 0)
    throw new ChatImportError("unrecognized")
  return counts
}

const BATCH_MESSAGES = 500
const BATCH_CHATS = 50
/** This many chats refused in a row means the database, not the chats. */
const MAX_FAILURES_IN_A_ROW = 5

export type ChatImportOutcome = ChatImportCounts & {
  ended: "finished" | "cancelled" | "failed"
}

/**
 * Add the chats the file holds that are not here yet. Chats saved before a
 * cancel or a failure stay, so the counts always describe what was added.
 */
export const importChatExport = async (
  parts: ChatFilePart[],
  { memory, ...options }: ChatImportOptions & { memory: boolean }
): Promise<ChatImportOutcome> => {
  const counts = emptyCounts()
  type Pending = Extract<ReadChat, { chat: ImportedChat }>
  let batch: Pending[] = []
  let batchMessages = 0
  let failures = 0

  const save = async (reads: Pending[]): Promise<void> => {
    try {
      const added = await addImportedChats(
        reads.map(({ chat }) => chat),
        { memory }
      )
      failures = 0
      for (const { chat, placeholders } of reads)
        /** Only the first of a chat repeated in this batch was added. */
        if (added.delete(chat.id)) countChat(counts, chat, placeholders)
        else counts.duplicates += 1
    } catch (error) {
      if (reads.length > 1) {
        for (const read of reads) await save([read])
        return
      }
      logger.warn("A chat could not be saved", "ChatImport", { error })
      counts.skipped.not_saved += 1
      failures += 1
      if (failures >= MAX_FAILURES_IN_A_ROW) throw error
    }
  }
  const flush = async (): Promise<void> => {
    const reads = batch
    batch = []
    batchMessages = 0
    if (reads.length > 0) await save(reads)
  }

  try {
    for await (const read of readChats(parts, options)) {
      counts.source ??= read.source
      if ("skipped" in read) {
        counts.skipped[read.skipped] += 1
        continue
      }
      batch.push(read)
      batchMessages += read.chat.messages.length
      if (batch.length >= BATCH_CHATS || batchMessages >= BATCH_MESSAGES)
        await flush()
    }
    await flush()
    return { ...counts, ended: "finished" }
  } catch (error) {
    if (options.signal.aborted) return { ...counts, ended: "cancelled" }
    logger.error("Chat import stopped", "ChatImport", { error })
    return { ...counts, ended: "failed" }
  } finally {
    await flushSave().catch((error: unknown) =>
      logger.warn("Imported chats were not flushed", "ChatImport", { error })
    )
  }
}
