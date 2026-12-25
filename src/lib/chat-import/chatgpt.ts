import { z } from "zod"
import { webAddress } from "@/lib/link-addresses"
import {
  type Draft,
  newDraft,
  orderTree,
  type SourceNode,
  toMillis
} from "./build-chat"
import type { ExportedChat } from "./open-webui"
import { MAX_CHAT_NODES } from "./types"

/**
 * ChatGPT data export. OpenAI publishes no schema, so every field is optional
 * and an unknown one is ignored; the shapes come from the open-source readers
 * named in the pull request.
 */

const text = z.string().optional().catch(undefined)
/** A bare `z.unknown()` rejects an object that leaves the key out. */
const anything = z.unknown().optional()
const list = z.array(z.unknown()).catch([])
const record = z.record(z.string(), z.unknown()).catch({})

const ConversationSchema = z.object({
  id: text,
  conversation_id: text,
  title: text,
  create_time: anything,
  update_time: anything,
  mapping: z.record(z.string(), z.unknown()),
  current_node: text,
  default_model_slug: text,
  gizmo_id: text
})
const NodeSchema = z.object({
  parent: text,
  children: z.array(z.string()).catch([]),
  message: anything
})
const MessageSchema = z.object({
  author: z.object({ role: z.string() }),
  recipient: text,
  create_time: anything,
  content: z.object({
    content_type: z.string().catch("text"),
    parts: list,
    text,
    title: text,
    url: text,
    result: text,
    language: text,
    thoughts: list
  }),
  metadata: record
})
type Message = z.infer<typeof MessageSchema>

const PartSchema = z.object({
  content_type: text,
  text,
  asset_pointer: text
})
const ThoughtSchema = z.object({ summary: text, content: text })
const AttachmentSchema = z.object({ id: text, name: text, mime_type: text })
const ReferenceSchema = z.object({
  matched_text: z.string(),
  alt: text,
  items: list
})
const CitedPageSchema = z.object({ url: z.string(), attribution: text })

/** Prompt scaffolding and browsing plumbing the source app never shows. */
const HIDDEN_CONTENT = new Set([
  "about_model_message",
  "about_user_message",
  "model_editable_context",
  "reasoning_recap",
  "sonic_webpage",
  "system_error",
  "tether_browsing_code",
  "tether_browsing_display",
  "user_editable_context"
])

/** With the space before it, kept only where it still parts two words. */
const MARKER = /( ?)\ue200([^\ue200\ue201]*)\ue201(?=([\s.,;:!?)])?)/g
const PRIVATE_USE = /[\ue200-\ue2ff]/g
const FENCED_CODE =
  /^[ \t]*(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\k<fence>[`~]*[ \t]*$|$(?![\s\S]))/
const INLINE_CODE = /(?<!`)(?<ticks>`+)(?!`)[^\n]*?(?<!`)\k<ticks>(?!`)/
const LEGACY_CITATION = /【\d+(?:†[^】]{0,80})?】/
/** A web picture to show here, and the block it opened, in 2024 and 2025. */
const PICTURE_REQUEST = /【\{\s*"image_fetch"[^】]{0,400}\}】[ \t]*\n?/
const CONTEXT_LIST = /^:::contextList[ \t]*\n(?<list>[\s\S]*?)^:::[ \t]*$/
/** Code comes first, so that what it holds is never taken for markup. */
const ANSWER_MARKUP = new RegExp(
  [
    `(?<code>${FENCED_CODE.source}|${INLINE_CODE.source})`,
    LEGACY_CITATION.source,
    PICTURE_REQUEST.source,
    CONTEXT_LIST.source
  ].join("|"),
  "gm"
)

/** An entity marker is `entity`, a separator, and `["type", "name", …]`. */
const entityName = (marker: string): string => {
  const [kind, payload] = marker.split("\ue202", 2)
  if (kind !== "entity" || !payload) return ""
  try {
    const name: unknown = JSON.parse(payload)
    return Array.isArray(name) && typeof name[1] === "string" ? name[1] : ""
  } catch {
    return ""
  }
}

/** Exports since 2025 list the cited pages and leave out the Markdown for them. */
const pageLinks = (pages: unknown[]): string => {
  const links = new Set<string>()
  for (const raw of pages) {
    const page = CitedPageSchema.safeParse(raw).data
    const address = webAddress(page?.url)
    if (!page || !address) continue
    const name =
      page.attribution?.replace(/[[\]\\`<>\s]+/g, " ").trim() ||
      new URL(address).hostname.replace(/^www\./, "")
    const target = address.replace(/\(/g, "%28").replace(/\)/g, "%29")
    links.add(`[${name}](${target})`)
  }
  return links.size > 0 ? `(${[...links].join(", ")})` : ""
}

/** Remove the markup made of ordinary characters, but not where code shows it. */
const withoutMarkup = (answer: string): string =>
  answer.replace(ANSWER_MARKUP, (...match) => {
    const { code, list }: Record<string, string | undefined> = match.at(-1)
    return code ?? (list ? withoutMarkup(list) : "")
  })

/**
 * Citations and named things sit in the text as private-use markers. Each is
 * replaced with the Markdown the export gives for it, or removed. The markup
 * made of ordinary characters is removed from answers only: in a question it
 * is something the user typed.
 */
const cleanText = (value: string, { author, metadata }: Message): string => {
  if (!/[\ue200-\ue2ff【]|^:::contextList/m.test(value)) return value
  const shown = new Map<string, string>()
  const references = metadata.content_references
  if (Array.isArray(references))
    for (const raw of references) {
      const reference = ReferenceSchema.safeParse(raw).data
      if (reference)
        shown.set(
          reference.matched_text,
          reference.alt || pageLinks(reference.items)
        )
    }
  const words = value
    .replace(MARKER, (match, space: string, body: string, end?: string) => {
      const link = shown.get(match.slice(space.length)) ?? entityName(body)
      return link || end === undefined ? space + link : ""
    })
    .replace(PRIVATE_USE, "")
  return author.role === "user" ? words : withoutMarkup(words)
}

const fenced = (code: string, language = ""): string => {
  const longest = (code.match(/`{3,}/g) ?? []).reduce(
    (length, run) => Math.max(length, run.length),
    2
  )
  const fence = "`".repeat(longest + 1)
  const label = /^[\w+#-]{1,20}$/.test(language) ? language : ""
  return `${fence}${label}\n${code}\n${fence}`
}

const readParts = (message: Message, draft: Draft): void => {
  const pictures = new Set<string>()
  const words: string[] = []
  for (const raw of message.content.parts) {
    if (typeof raw === "string") {
      words.push(raw)
      continue
    }
    const part = PartSchema.safeParse(raw).data
    if (!part) continue
    if (part.text !== undefined) words.push(part.text)
    else if (part.content_type === "image_asset_pointer") {
      draft.left.image += 1
      if (part.asset_pointer)
        pictures.add(part.asset_pointer.split("://").at(-1) ?? "")
    } else if (part.content_type?.includes("asset_pointer"))
      draft.left.file += 1
    else draft.left.other += 1
  }
  draft.texts.push(cleanText(words.join("\n"), message))

  const attachments = message.metadata.attachments
  if (!Array.isArray(attachments)) return
  for (const raw of attachments) {
    const attachment = AttachmentSchema.safeParse(raw).data
    if (!attachment || pictures.has(attachment.id ?? "")) continue
    if (attachment.mime_type?.startsWith("image/")) draft.left.image += 1
    else {
      draft.left.file += 1
      if (attachment.name) draft.fileNames.push(attachment.name)
    }
  }
}

const readAnswerOrQuestion = (message: Message, draft: Draft): void => {
  const { content, metadata } = message
  const interactive = z
    .object({ fallbackMarkdown: z.string().min(1) })
    .safeParse(metadata.model_dil_v2).data?.fallbackMarkdown
  if (interactive) {
    draft.texts.push(interactive.replace(/<\/?escape>/g, ""))
    return
  }
  switch (content.content_type) {
    case "text":
    case "multimodal_text":
      readParts(message, draft)
      return
    case "code":
      if (content.text) draft.texts.push(fenced(content.text, content.language))
      return
    case "tether_quote":
      if (content.text)
        draft.texts.push(
          [content.title, content.text]
            .filter(Boolean)
            .join("\n\n")
            .replace(/^/gm, "> ")
        )
      return
    default: {
      const readable = content.text ?? content.result
      if (readable?.trim()) draft.texts.push(readable)
      else if (content.parts.length > 0) readParts(message, draft)
      else draft.left.other += 1
    }
  }
}

const readThoughts = (message: Message): string =>
  message.content.thoughts
    .flatMap((raw) => {
      const thought = ThoughtSchema.safeParse(raw).data
      return [thought?.summary, thought?.content]
    })
    .filter(Boolean)
    .join("\n\n")

/** Add one of the steps ChatGPT shows as a single answer. */
const readStep = (message: Message, draft: Draft): void => {
  const { author, recipient, content, metadata } = message
  if (author.role === "tool") {
    /** The call itself was counted; only what it drew is new here. */
    draft.left.image += content.parts.filter(
      (part) =>
        PartSchema.safeParse(part).data?.content_type === "image_asset_pointer"
    ).length
    return
  }
  /** Newer exports drop `recipient`, and code addressed to nobody is a call. */
  const isCall = recipient
    ? recipient !== "all"
    : content.content_type === "code"
  if (isCall) draft.left.tool += 1
  else if (content.content_type === "thoughts")
    draft.thinking.push(readThoughts(message))
  else if (metadata.is_thinking_preamble_message === true)
    draft.thinking.push(
      content.parts.filter((part) => typeof part === "string").join("\n")
    )
  else readAnswerOrQuestion(message, draft)
}

const visibleMessage = (raw: unknown): Message | undefined => {
  const message = MessageSchema.safeParse(raw).data
  if (!message) return undefined
  const { role } = message.author
  if (role !== "user" && role !== "assistant" && role !== "tool")
    return undefined
  if (message.metadata.is_visually_hidden_from_conversation === true)
    return undefined
  return HIDDEN_CONTENT.has(message.content.content_type) ? undefined : message
}

export const isChatGptChat = (value: object): boolean => "mapping" in value

export const readChatGptChat = (
  value: unknown
): ExportedChat | "broken" | "too_large" => {
  const conversation = ConversationSchema.safeParse(value).data
  if (!conversation) return "broken"
  const entries = Object.entries(conversation.mapping)
  if (entries.length > MAX_CHAT_NODES) return "too_large"

  const messages = new Map<string, Message>()
  const nodes = new Map<string, SourceNode>()
  for (const [key, raw] of entries) {
    const node = NodeSchema.safeParse(raw).data
    if (!node) continue
    const message = visibleMessage(node.message)
    if (message) messages.set(key, message)
    nodes.set(key, {
      parent: node.parent,
      children: node.children,
      time: toMillis(message?.create_time)
    })
  }

  /**
   * One answer is many nodes: reasoning, tool calls, their results, the text.
   * They become one message, as the source app shows them, until the user
   * writes again or the chat branches. A scheduled task's runs follow each
   * other with no question between them, so each run starts its own.
   */
  const drafts: Draft[] = []
  const at = new Map<string, { draft: number | null; open: boolean }>()
  for (const { key, parent, onlyChild } of orderTree(nodes)) {
    const above = (parent !== null && at.get(parent)) || {
      draft: null,
      open: false
    }
    const open = above.open && onlyChild
    const message = messages.get(key)
    if (!message) {
      at.set(key, { draft: above.draft, open })
      continue
    }
    const isUser = message.author.role === "user"
    const startsRun = typeof message.metadata.automation_id === "string"
    let index = above.draft
    if (isUser || !open || startsRun || index === null) {
      index = drafts.length
      drafts.push(newDraft(isUser ? "user" : "assistant", above.draft))
    }
    const draft = drafts[index]
    draft.time ??= toMillis(message.create_time)
    if (isUser) readAnswerOrQuestion(message, draft)
    else {
      readStep(message, draft)
      const model = message.metadata.model_slug
      draft.model =
        typeof model === "string"
          ? model
          : (draft.model ?? conversation.default_model_slug)
    }
    at.set(key, { draft: index, open: !isUser })
  }

  /** Projects use the same field with their own prefix. */
  if (conversation.gizmo_id && !conversation.gizmo_id.startsWith("g-p-")) {
    const answer = drafts.find(({ role }) => role === "assistant")
    if (answer) answer.left.gpt = 1
  }

  return {
    sourceId: conversation.conversation_id || conversation.id,
    title: conversation.title,
    createdAt: toMillis(conversation.create_time),
    updatedAt: toMillis(conversation.update_time),
    drafts,
    openDraft: at.get(conversation.current_node ?? "")?.draft
  }
}
