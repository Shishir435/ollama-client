import {
  IMAGE_TOKENS,
  remainingInputTokens,
  textTokens
} from "@/lib/prompt-budget"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"
import type { ChatMessage } from "@/types"

export { packChatRequest, packProviderRequest } from "@/lib/prompt-budget"

/** Share of the free window one round of tool results may take. */
const TOOL_RESULT_SHARE = 0.75
/** What the messages around a result cost beyond its text. */
const RESULT_OVERHEAD_TOKENS = 120

/**
 * How many tokens the next tool result may take. A cap in characters alone let
 * one page of a mid-length article, or a shorter one in Chinese, fill the
 * window, and the turn then ended with an error instead of an answer.
 *
 * `outstanding` counts the calls still to answer in this round, so calls that
 * run together share the room and none can take what another needs.
 */
export const toolResultTokenLimit = ({
  provider,
  request,
  contextWindow,
  collected,
  outstanding
}: {
  provider: Pick<LLMProvider, "id" | "getOutputTokenLimit">
  request: ChatRequest
  contextWindow: number
  /** Results of this round that are not in the request yet. */
  collected: readonly Pick<ChatMessage, "content" | "images">[]
  outstanding: number
}): number => {
  const free = remainingInputTokens(provider, request, contextWindow)
  if (free === Infinity) return Infinity
  const taken = collected.reduce(
    (total, { content, images }) =>
      total +
      RESULT_OVERHEAD_TOKENS +
      textTokens(content) +
      (images?.length ?? 0) * IMAGE_TOKENS,
    0
  )
  const share = (free * TOOL_RESULT_SHARE - taken) / Math.max(1, outstanding)
  return Math.max(0, Math.floor(share) - RESULT_OVERHEAD_TOKENS)
}
