import { createAppError } from "@/lib/error-utils"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"

/** A conservative estimate until a provider supplies a local tokenizer. */
export const textTokens = (text: string): number => {
  let ascii = 0
  let bytes = 0
  for (const character of text) {
    if (character.charCodeAt(0) <= 127) ascii++
    else if (character.length === 2) bytes += 4
    else bytes += character.charCodeAt(0) < 2048 ? 2 : 3
  }
  return Math.ceil(ascii / 3) + bytes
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
  let inputTokens = 128 + textTokens(JSON.stringify(request.tools ?? []))
  const target = { providerId, model: request.model }
  for (const message of request.messages)
    inputTokens += messageTokens(message, target)
  // Leave room for provider role markers and tokenizer differences.
  if (paddedInput(inputTokens) + reserve > window)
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
