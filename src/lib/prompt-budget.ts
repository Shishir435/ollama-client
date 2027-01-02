import { createAppError } from "@/lib/error-utils"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"

/**
 * Tokens per character by script, as [first code point, last, tokens]. Each is
 * the cost measured on the least efficient of the llama3, mistral, qwen3, phi4,
 * gpt-oss and gemma3 tokenizers. `paddedInput` adds the safety margin.
 */
const SCRIPT_TOKENS: readonly (readonly [number, number, number])[] = [
  /** Accented Latin. */
  [0x0080, 0x024f, 1],
  /** Greek. */
  [0x0370, 0x03ff, 1.2],
  /** Cyrillic. */
  [0x0400, 0x052f, 0.5],
  /** Hebrew and Arabic. */
  [0x0590, 0x06ff, 1.2],
  /** Devanagari and Bengali. */
  [0x0900, 0x09ff, 1.5],
  /** Gurmukhi, Gujarati and Odia. */
  [0x0a00, 0x0b7f, 2],
  /** Tamil. */
  [0x0b80, 0x0bff, 1.5],
  /** Telugu, Kannada, Malayalam and Sinhala. */
  [0x0c00, 0x0dff, 2],
  /** Thai. */
  [0x0e00, 0x0e7f, 1.2],
  /** Burmese. */
  [0x1000, 0x109f, 2],
  /** Korean letters. */
  [0x1100, 0x11ff, 1.5],
  /** Vietnamese. */
  [0x1e00, 0x1eff, 2],
  /** Quotes, dashes and other punctuation. */
  [0x2000, 0x206f, 1],
  /** Chinese and Japanese. */
  [0x2e80, 0x9fff, 1.5],
  /** Korean syllables. */
  [0xac00, 0xd7af, 1.5],
  /** Chinese compatibility forms and full-width characters. */
  [0xf900, 0xfaff, 1.5],
  [0xff00, 0xffef, 1.5]
]

const characterTokens = (codePoint: number): number => {
  for (const [first, last, tokens] of SCRIPT_TOKENS) {
    if (codePoint < first) break
    if (codePoint <= last) return tokens
  }
  /** Unmeasured, emoji included: one token for each UTF-8 byte. */
  return codePoint > 0xffff ? 4 : codePoint < 0x800 ? 2 : 3
}

/** A conservative estimate until a provider supplies a local tokenizer. */
export const textTokens = (text: string): number => {
  let ascii = 0
  let other = 0
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint <= 127) ascii++
    else other += characterTokens(codePoint)
  }
  return Math.ceil(ascii / 3 + other)
}

export const outputReserve = (window: number, limit?: number) =>
  limit && limit > 0
    ? limit
    : Math.min(1024, Math.max(1, Math.floor(window / 4)))

export const paddedInput = (tokens: number) => Math.ceil(tokens * 1.15)
export const IMAGE_TOKENS = 2048

type ReplayTarget = { providerId?: string; model?: string }

/**
 * Counts what the target provider puts on the wire. Thinking is saved for
 * display and never sent back. Saved continuation blocks go only to the
 * provider and model that produced them; on the Anthropic wire they replace
 * the message's own text and tool calls.
 */
export function messageTokens(
  message: ChatRequest["messages"][number],
  target: ReplayTarget
) {
  const artifact = message.replayArtifact
  const replayed =
    message.role === "assistant" &&
    artifact &&
    artifact.providerId === target.providerId &&
    artifact.model === target.model
      ? textTokens(JSON.stringify(artifact.blocks) ?? "")
      : 0
  if (replayed && artifact?.wire === "anthropic") return 24 + replayed
  const extra = JSON.stringify({
    toolCalls: message.toolCalls,
    toolCallId: message.toolCallId
  })
  return (
    24 +
    replayed +
    textTokens(message.content) +
    textTokens(extra) +
    (message.images?.length ?? 0) * IMAGE_TOKENS
  )
}

const requestTokens = (request: ChatRequest, providerId?: string): number => {
  const target = { providerId, model: request.model }
  return request.messages.reduce(
    (total, message) => total + messageTokens(message, target),
    128 + textTokens(JSON.stringify(request.tools ?? []))
  )
}

/** Refuse an oversized pack intact: never silently lose policy, evidence or tool pairs. */
export const packChatRequest = (
  request: ChatRequest,
  contextWindow: number,
  resolvedOutputTokens?: number,
  providerId?: string
): ChatRequest => {
  if (!Number.isFinite(contextWindow)) return request
  const window = Math.max(1, Math.floor(contextWindow))
  const outputLimit = request.max_tokens ?? request.num_predict
  const reserve = resolvedOutputTokens ?? outputReserve(window, outputLimit)
  // Leave room for provider role markers and tokenizer differences.
  if (paddedInput(requestTokens(request, providerId)) + reserve > window)
    throw createAppError(
      "This request exceeds the model context window. This request was not sent. Shorten the conversation or attachments, reduce the output limit, or choose a larger context window.",
      {
        kind: "validation",
        status: 400,
        code: "OLC-CONTEXT-TOO-LARGE",
        messageKey: "chat.errors.request_context_limit",
        userMessage:
          "This request exceeds the model context window. This request was not sent. Shorten the conversation or attachments, reduce the output limit, or choose a larger context window."
      }
    )
  return request
}

/** Budget the same output allowance the provider will put on the wire. */
export const packProviderRequest = (
  provider: Pick<LLMProvider, "id" | "getOutputTokenLimit">,
  request: ChatRequest,
  contextWindow: number
): ChatRequest =>
  packChatRequest(
    request,
    contextWindow,
    provider.getOutputTokenLimit?.(request),
    provider.id
  )

/**
 * Tokens, as `textTokens` counts them, that can still join this request before
 * `packProviderRequest` refuses it.
 */
export const remainingInputTokens = (
  provider: Pick<LLMProvider, "id" | "getOutputTokenLimit">,
  request: ChatRequest,
  contextWindow: number
): number => {
  if (!Number.isFinite(contextWindow)) return Infinity
  const window = Math.max(1, Math.floor(contextWindow))
  const reserve =
    provider.getOutputTokenLimit?.(request) ??
    outputReserve(window, request.max_tokens ?? request.num_predict)
  return Math.max(
    0,
    Math.floor((window - reserve) / 1.15) - requestTokens(request, provider.id)
  )
}

/** The longest start of a text that counts as at most this many tokens. */
export const clipToTokens = (text: string, maxTokens: number): string => {
  let ascii = 0
  let other = 0
  let end = 0
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint <= 127) ascii++
    else other += characterTokens(codePoint)
    if (Math.ceil(ascii / 3 + other) > maxTokens) return text.slice(0, end)
    end += character.length
  }
  return text
}
