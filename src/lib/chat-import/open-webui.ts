import { z } from "zod"
import {
  type ChatParts,
  type Draft,
  newDraft,
  orderTree,
  type SourceNode,
  toMillis
} from "./build-chat"
import { MAX_CHAT_NODES } from "./types"

/**
 * Open WebUI chat export, from the shapes its own exporter has written:
 *
 * - since 0.1: `[{ id, title, chat: { title, history, messages }, created_at }]`
 * - older and hand-saved files: the inner `chat` object on its own
 * - before branches existed: a flat `messages` list with no `history`
 * - since 0.10: answers whose text can be in `output` items, not in `content`
 */

const text = z.string().optional().catch(undefined)
/** A bare `z.unknown()` rejects an object that leaves the key out. */
const anything = z.unknown().optional()
const list = z.array(z.unknown()).catch([])

const HistorySchema = z.object({
  messages: z.record(z.string(), z.unknown()),
  currentId: text
})
const BodySchema = z.object({
  id: text,
  title: text,
  history: HistorySchema.optional().catch(undefined),
  messages: list,
  timestamp: anything
})
const RowSchema = z.object({
  id: text,
  title: text,
  chat: BodySchema.optional().catch(undefined),
  created_at: anything,
  updated_at: anything
})
const MessageSchema = z.object({
  id: text,
  parentId: text,
  childrenIds: z.array(z.string()).catch([]),
  role: text,
  content: anything,
  output: list,
  files: list,
  model: text,
  timestamp: anything
})
type Message = z.infer<typeof MessageSchema>

const PartSchema = z.object({ type: text, text })
const OutputSchema = z.object({
  type: text,
  hidden: z.boolean().optional().catch(undefined),
  content: list,
  summary: anything
})
const FileSchema = z.object({
  type: text,
  name: text,
  content_type: text,
  file: z.object({ filename: text }).optional().catch(undefined)
})

export interface ExportedChat extends ChatParts {
  sourceId?: string
}

const partsText = (parts: unknown[]): string =>
  parts.map((part) => PartSchema.safeParse(part).data?.text ?? "").join("")

const unescapeHtml = (value: string): string =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:x27|39);/g, "'")
    .replace(/&amp;/g, "&")

const DETAILS_OPEN = '<details type="'
const DETAILS_CLOSE = "</details>"

/**
 * Saved answers carry reasoning and tool calls as `<details type="…">` blocks.
 * Searched by position rather than with one expression, so a file full of
 * unclosed blocks costs one pass.
 */
const takeDetails = (content: string, draft: Draft): string => {
  let rest = ""
  let from = 0
  for (;;) {
    const open = content.indexOf(DETAILS_OPEN, from)
    if (open < 0) break
    const bodyStart = content.indexOf(">", open)
    const close = bodyStart < 0 ? -1 : content.indexOf(DETAILS_CLOSE, bodyStart)
    if (close < 0) break
    const typeStart = open + DETAILS_OPEN.length
    const type = content.slice(typeStart, content.indexOf('"', typeStart))
    rest += content.slice(from, open)
    if (type === "reasoning")
      draft.thinking.push(
        unescapeHtml(
          content
            .slice(bodyStart + 1, close)
            .replace(/^\s*<summary>[^<]*<\/summary>/, "")
        )
          .replace(/^> ?/gm, "")
          .trim()
      )
    else draft.left.tool += 1
    from = close + DETAILS_CLOSE.length
  }
  return rest + content.slice(from)
}

/** Generated images are saved as links that only the source server can answer. */
const INLINE_IMAGE =
  /!\[[^\]\n]{0,200}\]\((?:data:image\/|\/(?:api|cache)\/)[^)\s]*\)/g

const readContent = (message: Message, draft: Draft): void => {
  let content = ""
  if (typeof message.content === "string") content = message.content
  else if (Array.isArray(message.content)) {
    content = partsText(message.content)
    draft.left.image += message.content.filter(
      (part) => PartSchema.safeParse(part).data?.type === "image_url"
    ).length
  }
  if (draft.role === "assistant") content = takeDetails(content, draft)
  content = content.replace(INLINE_IMAGE, () => {
    draft.left.image += 1
    return ""
  })

  const items = message.output.flatMap(
    (item) => OutputSchema.safeParse(item).data ?? []
  )
  if (!content.trim())
    content = items
      .filter(({ type }) => type === "message")
      .map((item) => partsText(item.content))
      .filter((part) => part.trim())
      .join("\n")
  if (draft.thinking.length === 0)
    draft.thinking.push(
      ...items
        .filter(({ type }) => type === "reasoning")
        .map(({ summary, content: body }) =>
          partsText(Array.isArray(summary) && summary.length ? summary : body)
        )
    )
  if (draft.left.tool === 0)
    draft.left.tool = items.filter(
      ({ type, hidden }) =>
        !hidden &&
        type !== undefined &&
        (type.endsWith("_call") || type === "open_webui:code_interpreter")
    ).length
  draft.texts.push(content)
}

const readFiles = (message: Message, draft: Draft): void => {
  for (const raw of message.files) {
    const file = FileSchema.safeParse(raw).data
    if (!file || file.type === "web_search") continue
    if (file.type === "image" || file.content_type?.startsWith("image/")) {
      draft.left.image += 1
      continue
    }
    draft.left.file += 1
    const name = file.name ?? file.file?.filename
    if (name) draft.fileNames.push(name)
  }
}

/** A list from before branches existed: each message answers the one above. */
const chainMessages = (raw: unknown[]): Map<string, Message> => {
  const messages = new Map<string, Message>()
  let previous: string | undefined
  raw.forEach((value, index) => {
    const parsed = MessageSchema.safeParse(value)
    if (!parsed.success) return
    const key = parsed.data.id || `message-${index}`
    messages.set(key, {
      ...parsed.data,
      parentId: parsed.data.parentId ?? previous
    })
    previous = key
  })
  return messages
}

export const isOpenWebUiChat = (value: object): boolean => {
  const body = (value as { chat?: unknown }).chat ?? value
  return (
    typeof body === "object" &&
    body !== null &&
    ("history" in body ||
      Array.isArray((body as { messages?: unknown }).messages))
  )
}

export const readOpenWebUiChat = (
  value: unknown
): ExportedChat | "broken" | "too_large" => {
  const row = RowSchema.safeParse(value).data
  const body = row?.chat ?? BodySchema.safeParse(value).data
  if (!row || !body) return "broken"
  if (!body.history && body.messages.length === 0) return "broken"

  let messages = new Map<string, Message>()
  const saved = Object.entries(body.history?.messages ?? {})
  if (Math.max(saved.length, body.messages.length) > MAX_CHAT_NODES)
    return "too_large"
  for (const [key, raw] of saved) {
    const parsed = MessageSchema.safeParse(raw)
    if (parsed.success) messages.set(key, parsed.data)
  }
  if (messages.size === 0) messages = chainMessages(body.messages)
  if (messages.size === 0 && saved.length + body.messages.length > 0)
    return "broken"

  const nodes = new Map<string, SourceNode>()
  for (const [key, message] of messages)
    nodes.set(key, {
      parent: message.parentId,
      children: message.childrenIds,
      time: toMillis(message.timestamp)
    })

  const drafts: Draft[] = []
  const draftOf = new Map<string, number | null>()
  for (const { key, parent } of orderTree(nodes)) {
    const above = parent === null ? null : (draftOf.get(parent) ?? null)
    const message = messages.get(key)
    /** Only answers have output items, and some are saved without a role. */
    const role =
      message?.role ?? (message?.output.length ? "assistant" : undefined)
    if (!message || (role !== "user" && role !== "assistant")) {
      draftOf.set(key, above)
      continue
    }
    const draft = newDraft(role, above)
    draft.time = nodes.get(key)?.time
    if (role === "assistant") draft.model = message.model
    readContent(message, draft)
    readFiles(message, draft)
    draftOf.set(key, drafts.length)
    drafts.push(draft)
  }

  return {
    sourceId: row.id || body.id,
    title: row.title || body.title,
    createdAt: toMillis(row.created_at) ?? toMillis(body.timestamp),
    updatedAt: toMillis(row.updated_at),
    drafts,
    openDraft: draftOf.get(body.history?.currentId ?? "")
  }
}
