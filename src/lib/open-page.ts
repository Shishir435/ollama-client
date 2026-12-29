import type { ProviderConfig } from "@/lib/providers/types"
import {
  getEffectiveToolFamilySettings,
  getToolModelOverride
} from "@/lib/tools/tool-model-overrides"
import { isOwnNetworkModel } from "@/lib/workspaces/policy"

/**
 * Whether questions to this model bring the page open beside the chat.
 *
 * A model that calls tools reads the page when it needs to. One that cannot
 * never saw it, and nothing said so, so the page is offered with the question.
 * That sends page text without anyone asking for it, so it stays on the user's
 * own machines, and switching off the browser tools switches this off too.
 */
export const readsOpenPage = async (
  provider: Pick<ProviderConfig, "id" | "baseUrl">,
  model: string,
  toolCalling: boolean
): Promise<boolean> => {
  if (toolCalling || !isOwnNetworkModel(provider, model)) return false
  const [settings, override] = await Promise.all([
    getEffectiveToolFamilySettings(provider.id, model),
    getToolModelOverride(provider.id, model)
  ])
  return (
    settings.enabled &&
    settings.families.browser &&
    !override?.nonNativeToolFallback
  )
}
