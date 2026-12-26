export type ChatImportSource = "open-webui" | "chatgpt"

/** What an import leaves out and marks with a short note in the message. */
export const PLACEHOLDER_KINDS = [
  "image",
  "file",
  "tool",
  "gpt",
  "other"
] as const
export type PlaceholderKind = (typeof PLACEHOLDER_KINDS)[number]

export const SKIP_REASONS = [
  "broken",
  "empty",
  "too_large",
  "not_chat",
  "not_saved"
] as const
export type SkipReason = (typeof SKIP_REASONS)[number]

/** Text the reader needs but cannot translate itself. */
export interface ChatImportText {
  untitled: string
  placeholder: (kind: PlaceholderKind, name?: string) => string
}

export interface ImportedMessage {
  role: "user" | "assistant"
  content: string
  thinking?: string
  model?: string
  timestamp: number
  /** Position of the parent in the chat's list; always an earlier message. */
  parent: number | null
}

export interface ImportedChat {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: ImportedMessage[]
  /** Position of the message the open branch ends on. */
  leaf: number
}

export type ChatImportErrorCode = "unrecognized" | "unreadable" | "too_large"

export class ChatImportError extends Error {
  constructor(
    readonly code: ChatImportErrorCode,
    cause?: unknown
  ) {
    super(`Chat import failed: ${code}`, { cause })
    this.name = "ChatImportError"
  }
}

/** One chat's JSON. Older Open WebUI chats hold their images inline. */
export const MAX_CHAT_BYTES = 64 * 1024 * 1024
/** All chat JSON in one file, unpacked. */
export const MAX_JSON_BYTES = 1024 * 1024 * 1024
/** A ZIP is held in memory while it is read, attachments included. */
export const MAX_ZIP_BYTES = 500 * 1024 * 1024
export const MAX_CHAT_NODES = 20_000
export const MAX_JSON_DEPTH = 128
