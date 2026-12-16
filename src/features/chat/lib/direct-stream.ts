import { packProviderRequest } from "@/lib/prompt-budget"
import { configuredEndpoint } from "@/lib/providers/base-url"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import { getStoredModelConfigFor } from "@/lib/repositories/model-configs"
import { isLocalModel } from "@/lib/workspaces/policy"
import type { ChatMessage, SelectedModelRef } from "@/types"

/** A local-only workspace refused a model that is not local. */
export class LocalModelRequiredError extends Error {}

/**
 * Send directly to a single chosen provider. No turn ledger, memory,
 * connectors, automatic page context, remote markdown or saved messages.
 * Video notes use it so a transcript never enters chat history.
 */
export async function streamDirect(
  ref: SelectedModelRef & { baseUrl: string },
  messages: ChatMessage[],
  signal: AbortSignal,
  onText: (delta: string) => void,
  localOnly = false
) {
  const provider = await ProviderFactory.getProviderForModel(
    ref.modelId,
    ref.providerId
  )
  assertProviderEnabled(provider, ref.modelId)
  if (
    provider.config.id !== ref.providerId ||
    configuredEndpoint(provider.config) !==
      configuredEndpoint({ id: ref.providerId, baseUrl: ref.baseUrl })
  )
    throw new Error("Provider changed")
  if (localOnly && !isLocalModel(provider.config, ref.modelId))
    throw new LocalModelRequiredError()
  const config = await getStoredModelConfigFor(ref.modelId, ref.providerId)
  const limit = await resolveProviderNumCtx(
    provider,
    ref.modelId,
    config?.num_ctx,
    { signal }
  )
  signal.throwIfAborted()
  const request = packProviderRequest(
    provider,
    {
      model: ref.modelId,
      messages,
      num_ctx: limit,
      num_predict: config?.num_predict
    },
    limit
  )
  let failed = false
  await provider.streamChat(
    request,
    (chunk) => {
      if (chunk.error) failed = true
      if (!failed && !signal.aborted && chunk.delta) onText(chunk.delta)
    },
    signal
  )
  if (failed) throw new Error("Direct response failed")
}
