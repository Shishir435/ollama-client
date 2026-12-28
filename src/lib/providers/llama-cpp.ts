import { createAppError, getErrorMessage } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import type { ProviderModel } from "@/types"
import { resolveProviderBaseUrl } from "./base-url"
import { CAPABILITY_TAG_TOOL_USE } from "./capabilities"
import { OpenAICompatibleProvider } from "./openai-compatible"
import { readOptionalMetadata } from "./optional-metadata"
import { type EmbeddingSupport, type ProviderConfig, ProviderId } from "./types"

/**
 * Specialized provider for llama.cpp hybrid response format.
 */
interface LlamaCppModel {
  id?: string
  name?: string
  model?: string
  created?: number
  size?: number | string
  meta?: {
    n_params?: number
    n_ctx_train?: number
    size?: number | string
  }
}

/**
 * What the server says about the model it has loaded: its slot window, which
 * training metadata does not give, and whether the chat template can carry
 * tools. The server answers the second by rendering a whole exchange, tool call
 * and tool reply included, so a template that rejects the reply fails it.
 */
const loadedModelHints = (
  baseUrl: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<ProviderModel["capabilityHints"]> =>
  readOptionalMetadata(
    async (bounded) => {
      const response = await fetch(`${baseUrl.replace(/\/v1\/?$/, "")}/props`, {
        headers,
        signal: bounded
      })
      if (!response.ok) return undefined
      const props = await response.json()
      const size = props?.default_generation_settings?.n_ctx
      const template = props?.chat_template_caps
      const hints = {
        ...(typeof size === "number" && Number.isSafeInteger(size) && size > 0
          ? { contextLength: size }
          : {}),
        ...(template?.supports_tools === true &&
        template.supports_tool_calls === true
          ? { capabilityTags: [CAPABILITY_TAG_TOOL_USE] }
          : {})
      }
      return Object.keys(hints).length ? hints : undefined
    },
    undefined,
    signal
  )

const refusesTools = (error: unknown): boolean =>
  /requires --jinja/i.test(
    `${(error as { debug?: unknown })?.debug ?? ""} ${getErrorMessage(error)}`
  )

export class LlamaCppProvider extends OpenAICompatibleProvider {
  id = ProviderId.LLAMA_CPP

  constructor(config: ProviderConfig) {
    super(config)
    this.capabilities = {
      ...this.capabilities,
      modelPull: false,
      modelUnload: false,
      modelDelete: false,
      providerVersion: false,
      /**
       * llama.cpp exposes OpenAI tool transport, but support depends on the
       * loaded model's chat template. Some can emit a tool call yet reject the
       * follow-up `tool` role with HTTP 500, so native tools need evidence
       * about the model: what the server reports, a probe or the user's word.
       */
      toolCalling: false
    }
  }

  /**
   * A server started with `--no-jinja` reports what its template could do and
   * then refuses every request that has tools. The question is asked without.
   */
  override async streamChat(
    ...[request, onChunk, signal]: Parameters<
      OpenAICompatibleProvider["streamChat"]
    >
  ): Promise<void> {
    try {
      await super.streamChat(request, onChunk, signal)
    } catch (error) {
      if (!request.tools?.length || !refusesTools(error)) throw error
      logger.info("The server takes no tools; asking without them", "LlamaCpp")
      await super.streamChat({ ...request, tools: undefined }, onChunk, signal)
    }
  }

  async getEmbeddingSupport(): Promise<EmbeddingSupport> {
    return {
      supported: true,
      mode: "openai-compatible",
      notes:
        "Requires llama.cpp server started with embeddings support and compatible pooling."
    }
  }

  async getModels(signal?: AbortSignal): Promise<ProviderModel[]> {
    const cleanBase = resolveProviderBaseUrl(this.config)

    // Try multiple endpoints to be robust against user config
    const endpoints = [
      `${cleanBase}/models`,
      `${cleanBase.replace(/\/v1$/, "")}/v1/models`
    ]

    // Use a Set to avoid duplicate requests if cleanBase already has /v1
    const uniqueEndpoints = Array.from(new Set(endpoints))

    let response: Response | null = null
    let refused: Response | null = null
    for (const url of uniqueEndpoints) {
      try {
        logger.debug(`Fetching models from ${url}`, "LlamaCpp")
        const res = await fetch(url, {
          headers: this.authHeaders(),
          ...(signal ? { signal } : {})
        })
        if (res.ok) {
          response = res
          break
        }
        if (res.status === 401) refused = res
      } catch (e) {
        if (signal?.aborted) throw e
        logger.warn(`Failed to fetch from ${url}`, "LlamaCpp", { error: e })
      }
    }

    if (!response && refused) {
      await this.responseError(refused, "Model list failed", cleanBase)
    }

    if (!response) {
      logger.error("All model fetch attempts failed.", "LlamaCpp")
      throw createAppError(
        "Failed to connect to llama.cpp server. Check if the service is running and the URL is correct.",
        {
          kind: "provider",
          providerId: ProviderId.LLAMA_CPP,
          retryable: true
        }
      )
    }

    try {
      const json = await response.json()
      // Llama.cpp returns { data: [ { id: "...", meta: { ... } } ] }
      logger.debug("Raw response", "LlamaCpp", { response: json })

      const list = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.models)
          ? json.models
          : []
      /**
       * An unqualified /props describes one model. A router serving several
       * cannot say whose window it reported, so the hints stay unknown.
       */
      const capabilityHints =
        list.length === 1
          ? await loadedModelHints(cleanBase, this.authHeaders(), signal)
          : undefined

      return list.map((item: LlamaCppModel) => {
        const id = item.id || item.name || item.model || ""
        const meta = item.meta || {}

        let paramSize = ""
        if (meta.n_params) {
          const params = meta.n_params / 1_000_000_000
          paramSize = `${params.toFixed(1).replace(/\.0$/, "")}B`
        }

        // Robust size parsing: check meta.size, top-level size, or parse string
        let size = 0
        if (meta.size) {
          size =
            typeof meta.size === "string" ? parseInt(meta.size, 10) : meta.size
        } else if (item.size) {
          size =
            typeof item.size === "string" ? parseInt(item.size, 10) : item.size
        }

        return {
          name: id,
          model: id,
          modified_at: item.created
            ? new Date(item.created * 1000).toISOString()
            : new Date().toISOString(),
          size: size || 0,
          digest: id,
          details: {
            parent_model: "",
            format: "gguf",
            family: "llama-cpp",
            families: [],
            parameter_size: paramSize,
            quantization_level: ""
          },
          ...(capabilityHints && { capabilityHints })
        }
      })
    } catch (e) {
      logger.error("Model parse failed", "LlamaCpp", { error: e })
      throw createAppError("Failed to parse response from llama.cpp server", {
        kind: "provider",
        providerId: ProviderId.LLAMA_CPP,
        cause: e
      })
    }
  }
}
