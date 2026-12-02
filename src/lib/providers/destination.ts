import { configuredEndpoint, providerEndpointScope } from "./base-url"
import type { ProviderConfig } from "./types"

/** Where a prompt goes, in the two words a person can act on. */
export type PromptDestination =
  | { kind: "device" }
  | { kind: "remote"; host: string }

/**
 * Where the selected model's provider receives the prompt, judged from its
 * address alone. A loopback address is this device; every other host, a
 * private-network one included, is another machine and is named by hostname
 * only — never the path, query or credentials the address may carry. An
 * address that cannot be read says nothing rather than guessing.
 *
 * A loopback proxy that forwards to a hosted model is still reported as this
 * device, because the address is all the extension can see.
 */
export const resolvePromptDestination = (
  config: Pick<ProviderConfig, "id" | "baseUrl">
): PromptDestination | null => {
  const scope = providerEndpointScope(config)
  if (scope === "loopback") return { kind: "device" }
  if (scope === "invalid") return null
  try {
    const host = new URL(configuredEndpoint(config) ?? "").hostname
    return host ? { kind: "remote", host: host.replace(/^\[|\]$/g, "") } : null
  } catch {
    return null
  }
}
