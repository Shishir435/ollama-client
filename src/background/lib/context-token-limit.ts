import { logger } from "@/lib/logger"
import { messageTokens, remainingInputTokens } from "@/lib/prompt-budget"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import type { ChatMessage } from "@/types"

/** What the system prompt, the tools and the question may need beside it. */
const CONTEXT_SHARE = 0.75
/** A long chat still leaves the page it is asked about this part. */
const MIN_CONTEXT_SHARE = 0.25

/**
 * How many tokens of page, file and memory text a question can bring to this
 * model. Undefined when the window cannot be told: the user's own limits then
 * stand alone, as they did.
 */
export const resolveContextTokenLimit = async ({
  model,
  providerId,
  messages,
  hint,
  signal
}: {
  model: string
  providerId?: string
  messages: ChatMessage[]
  hint?: number
  signal?: AbortSignal
}): Promise<number | undefined> => {
  try {
    const provider = await ProviderFactory.getProviderForModel(
      model,
      providerId
    )
    const params = await getResolvedModelConfig(model, providerId)
    const window = await resolveProviderNumCtx(
      provider,
      model,
      params.num_ctx,
      { signal, hint }
    )
    const free = remainingInputTokens(
      provider,
      {
        model,
        messages: [],
        num_ctx: window,
        num_predict: params.num_predict,
        reasoningEffort: params.reasoning_effort
      },
      window
    )
    const history = messages.reduce(
      (sum, message) =>
        sum + messageTokens(message, { providerId: provider.id, model }),
      0
    )
    return Math.floor(
      Math.max(free * MIN_CONTEXT_SHARE, (free - history) * CONTEXT_SHARE)
    )
  } catch (error) {
    signal?.throwIfAborted()
    logger.debug("The context window is unknown", "contextTokenLimit", {
      error
    })
    return undefined
  }
}
