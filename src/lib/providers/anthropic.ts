import { isRetryableProviderStatus } from "@ollama-client/runtime-core/retry"
import { z } from "zod"
import { createAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import {
  classifyProviderError,
  providerErrorMessageKey,
  providerErrorUserMessage,
  readProviderStreamChunk,
  throwProviderConnectionError,
  throwProviderRefusal,
  throwProviderResponseError
} from "@/lib/providers/provider-errors"
import type { ToolCall, ToolDefinition } from "@/lib/tools/types"
import type { ChatMessage, ChatStreamMessage, ProviderModel } from "@/types"
import { ANTHROPIC_PROVIDER_CAPABILITIES } from "./capabilities"
import {
  createProviderReplayArtifact,
  getProviderReplayBlocks
} from "./provider-replay"
import {
  anthropicCanDisableThinking,
  anthropicSupportsAdaptiveThinking,
  claudeTakesTemperature,
  isClaudeModel,
  resolveReasoningEffortSupport
} from "./reasoning-effort"
import { decodeProviderJson } from "./response-decoding"
import { resolveProviderServiceProfile } from "./service-profile"
import { createToolCallId } from "./tool-call-id"
import type {
  ChatRequest,
  EmbeddingSupport,
  LLMProvider,
  ProviderConfig
} from "./types"
import { ProviderServiceProfile } from "./types"

const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1"
const ANTHROPIC_VERSION = "2023-06-01"

type AnthropicContentBlock = Record<string, unknown>
interface AnthropicMessage {
  role: "user" | "assistant"
  content: AnthropicContentBlock[]
}

const textBlock = (text: string): AnthropicContentBlock => ({
  type: "text",
  text
})

const appendMessage = (
  messages: AnthropicMessage[],
  role: AnthropicMessage["role"],
  blocks: AnthropicContentBlock[]
) => {
  if (blocks.length === 0) return
  const previous = messages.at(-1)
  if (previous?.role === role) {
    previous.content.push(...blocks)
    return
  }
  messages.push({ role, content: blocks })
}

/**
 * Convert app messages to native Claude Messages API content blocks.
 * Tool results are user blocks keyed by `tool_use_id`; consecutive results are
 * merged into one user turn as required by multi-tool calls.
 */
const mapMessages = (
  messages: ChatMessage[],
  expectedReplay: { providerId: string; model: string }
): { system?: string[]; messages: AnthropicMessage[] } => {
  /**
   * Kept as separate blocks, in order: the leading prompt is the stable,
   * cacheable one, and a trailing system message carrying per-turn context
   * must not be joined into it, or every turn would rewrite the cached text.
   */
  const system = messages
    .filter((message) => message.role === "system" && message.content.trim())
    .map((message) => message.content)
  const mapped: AnthropicMessage[] = []

  for (const message of messages) {
    if (message.role === "system") continue

    if (message.role === "tool") {
      appendMessage(mapped, "user", [
        {
          type: "tool_result",
          tool_use_id: message.toolCallId,
          content: message.content,
          // Denials and failed executions must read as errors, or Claude
          // treats the failure text as a successful result and reasons on.
          is_error: message.toolIsError === true
        }
      ])
      continue
    }

    if (message.role === "assistant") {
      const replayBlocks = getProviderReplayBlocks(message.replayArtifact, {
        wire: "anthropic",
        ...expectedReplay
      })
      if (replayBlocks) {
        appendMessage(mapped, "assistant", replayBlocks)
        continue
      }
    }

    const blocks: AnthropicContentBlock[] = []
    if (message.content) blocks.push(textBlock(message.content))

    if (message.role === "assistant" && message.toolCalls?.length) {
      blocks.push(
        ...message.toolCalls.map((call) => ({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.arguments ?? {}
        }))
      )
    }

    if (message.role === "user" && message.images?.length) {
      blocks.push(
        ...message.images.map((image) => ({
          type: "image",
          source: {
            type: "base64",
            media_type: image.mimeType,
            data: image.base64
          }
        }))
      )
    }

    appendMessage(
      mapped,
      message.role === "assistant" ? "assistant" : "user",
      blocks
    )
  }

  return { system: system.length ? system : undefined, messages: mapped }
}

const mapTool = (tool: ToolDefinition) => ({
  name: tool.name,
  description: tool.description,
  input_schema: tool.parameters
})

const OptionalString = z.string().optional().catch(undefined)
const UsageSchema = z
  .object({
    input_tokens: z.number().optional().catch(undefined),
    cache_read_input_tokens: z.number().optional().catch(undefined),
    cache_creation_input_tokens: z.number().optional().catch(undefined),
    output_tokens: z.number().optional().catch(undefined)
  })
  .passthrough()

const AnthropicStreamEventSchema = z
  .object({
    type: z.string().min(1),
    index: z.number().int().nonnegative().optional().catch(undefined),
    content_block: z
      .object({
        type: OptionalString,
        id: OptionalString,
        name: OptionalString,
        text: OptionalString,
        thinking: OptionalString,
        signature: OptionalString,
        data: OptionalString,
        input: z.record(z.string(), z.unknown()).optional().catch(undefined)
      })
      .passthrough()
      .optional()
      .catch(undefined),
    delta: z
      .object({
        type: OptionalString,
        text: OptionalString,
        thinking: OptionalString,
        signature: OptionalString,
        stop_reason: OptionalString,
        partial_json: OptionalString
      })
      .passthrough()
      .optional()
      .catch(undefined),
    message: z
      .object({ usage: UsageSchema.optional().catch(undefined) })
      .passthrough()
      .optional()
      .catch(undefined),
    usage: UsageSchema.optional().catch(undefined),
    error: z
      .object({ message: OptionalString, type: OptionalString })
      .passthrough()
      .optional()
      .catch(undefined)
  })
  .passthrough()
type AnthropicStreamEvent = z.infer<typeof AnthropicStreamEventSchema>

const AnthropicModelCatalogSchema = z
  .object({
    data: z.array(
      z
        .object({
          id: z.string().min(1),
          display_name: OptionalString,
          created_at: OptionalString,
          capabilities: z
            .object({
              effort: z
                .object({
                  supported: z.boolean().optional(),
                  minimal: z.object({ supported: z.boolean() }).optional(),
                  low: z.object({ supported: z.boolean() }).optional(),
                  medium: z.object({ supported: z.boolean() }).optional(),
                  high: z.object({ supported: z.boolean() }).optional(),
                  xhigh: z.object({ supported: z.boolean() }).optional(),
                  max: z.object({ supported: z.boolean() }).optional()
                })
                .passthrough()
                .optional()
            })
            .passthrough()
            .optional()
        })
        .passthrough()
    )
  })
  .passthrough()

const DEFAULT_OUTPUT_TOKENS = 4096
/** Thinking counts against the limit, so 4096 cut long answers short. */
const CLAUDE_OUTPUT_TOKENS = 16_000

/** What an answer may take when the user set no limit. */
const defaultOutputTokens = ({ model, num_ctx }: ChatRequest): number => {
  if (!/claude-(?:[a-z]+-)?[4-9]/.test(model.toLowerCase()))
    return DEFAULT_OUTPUT_TOKENS
  /** Room kept for the answer must not crowd out a small window's question. */
  return num_ctx && num_ctx > 0
    ? Math.min(
        CLAUDE_OUTPUT_TOKENS,
        Math.max(DEFAULT_OUTPUT_TOKENS, Math.floor(num_ctx / 4))
      )
    : CLAUDE_OUTPUT_TOKENS
}

const requestedOutputTokens = (request: ChatRequest): number => {
  const raw = request.max_tokens ?? request.num_predict ?? -1
  return raw > 0 ? raw : defaultOutputTokens(request)
}

export class AnthropicProvider implements LLMProvider {
  id: string
  capabilities = { ...ANTHROPIC_PROVIDER_CAPABILITIES }

  constructor(public config: ProviderConfig) {
    this.id = String(config.id)
  }

  private get baseUrl(): string {
    return (this.config.baseUrl || DEFAULT_ANTHROPIC_BASE_URL).replace(
      /\/+$/,
      ""
    )
  }

  private headers(): Record<string, string> {
    const brandedAnthropic =
      resolveProviderServiceProfile(this.config) ===
      ProviderServiceProfile.ANTHROPIC
    return {
      "content-type": "application/json",
      ...(this.config.apiKey ? { "x-api-key": this.config.apiKey } : {}),
      "anthropic-version": ANTHROPIC_VERSION,
      ...(brandedAnthropic
        ? { "anthropic-dangerous-direct-browser-access": "true" }
        : {})
    }
  }

  private responseError(response: Response, model?: string): Promise<never> {
    return throwProviderResponseError(response, {
      label: "Anthropic Error",
      providerId: this.id,
      baseUrl: this.baseUrl,
      providerName: this.config.name,
      model,
      apiKeyMissing: !this.config.apiKey?.trim()
    })
  }

  async getModels(signal?: AbortSignal): Promise<ProviderModel[]> {
    const response = await fetch(`${this.baseUrl}/models`, {
      headers: this.headers(),
      ...(signal ? { signal } : {})
    })
    if (!response.ok) {
      await this.responseError(response)
    }

    const payload = await decodeProviderJson(
      response,
      AnthropicModelCatalogSchema,
      {
        providerId: this.id,
        providerName: this.config.name,
        baseUrl: this.baseUrl,
        label: "model catalog",
        userMessage: "Anthropic returned an invalid model list."
      }
    )
    return payload.data.map((model) => {
      const reportedEfforts = model.capabilities?.effort
        ? (
            ["minimal", "low", "medium", "high", "xhigh", "max"] as const
          ).filter(
            (effort) => model.capabilities?.effort?.[effort]?.supported === true
          )
        : undefined
      const reasoning = reportedEfforts?.length
        ? resolveReasoningEffortSupport(this.config, model.id, {
            supportedEfforts: [...reportedEfforts]
          })
        : undefined
      return {
        name: model.id,
        model: model.id,
        modified_at: model.created_at || new Date().toISOString(),
        size: 0,
        digest: model.id,
        details: {
          parent_model: "",
          format: "anthropic",
          family: "anthropic",
          families: ["anthropic"],
          parameter_size: "",
          quantization_level: ""
        },
        ...(reasoning && { capabilityHints: { reasoning } })
      }
    })
  }

  private hasReplayableToolHistory(request: ChatRequest): boolean {
    const assistantToolTurns = request.messages.filter(
      (message) => message.role === "assistant" && message.toolCalls?.length
    )
    const hasToolHistory = request.messages.some(
      (message) => message.role === "tool" || message.toolCalls?.length
    )
    if (!hasToolHistory) return true
    return (
      assistantToolTurns.length > 0 &&
      assistantToolTurns.every((message) =>
        Boolean(
          getProviderReplayBlocks(message.replayArtifact, {
            wire: "anthropic",
            providerId: this.id,
            model: request.model
          })
        )
      )
    )
  }

  private resolveThinkingPolicy(request: ChatRequest) {
    const configuredEffort = request.reasoningEffort
    const brandedAnthropic =
      resolveProviderServiceProfile(this.config) ===
      ProviderServiceProfile.ANTHROPIC
    const supportsAdaptive =
      brandedAnthropic && anthropicSupportsAdaptiveThinking(request.model)
    const canDisable =
      supportsAdaptive && anthropicCanDisableThinking(request.model)
    const chosenEffort =
      configuredEffort &&
      configuredEffort !== "auto" &&
      configuredEffort !== "enabled" &&
      configuredEffort !== "none"
        ? configuredEffort
        : undefined
    /** A model that always thinks thinks least at its lowest effort. */
    const explicitEffort =
      configuredEffort === "none" && supportsAdaptive && !canDisable
        ? "low"
        : chosenEffort
    /** A fixed thinking budget is refused by every model that sets its own. */
    const thinkEnabled =
      Boolean(request.think) &&
      !supportsAdaptive &&
      request.tool_choice !== "required" &&
      this.hasReplayableToolHistory(request)
    return {
      configuredEffort,
      explicitEffort,
      thinkEnabled,
      adaptiveThinking:
        Boolean(explicitEffort || request.think) &&
        supportsAdaptive &&
        request.tool_choice !== "required",
      adaptiveThinkingDisabled: configuredEffort === "none" && canDisable,
      compatibleThinking:
        !brandedAnthropic &&
        Boolean(configuredEffort && configuredEffort !== "auto")
    }
  }

  private resolveThinkingField(
    policy: ReturnType<AnthropicProvider["resolveThinkingPolicy"]>,
    thinkingBudget: number
  ): Record<string, unknown> | undefined {
    if (policy.adaptiveThinking) return { type: "adaptive" }
    if (policy.adaptiveThinkingDisabled) return { type: "disabled" }
    if (policy.compatibleThinking) {
      return {
        type: policy.configuredEffort === "none" ? "disabled" : "enabled"
      }
    }
    if (policy.thinkEnabled) {
      return { type: "enabled", budget_tokens: thinkingBudget }
    }
    return undefined
  }

  /** Share the exact wire allowance with request budgeting, including thinking. */
  getOutputTokenLimit(request: ChatRequest): number {
    const requested = requestedOutputTokens(request)
    return this.resolveThinkingPolicy(request).thinkEnabled
      ? Math.max(requested, Math.max(1024, Math.floor(requested / 2)) + 1024)
      : requested
  }

  private buildStreamBody(request: ChatRequest): Record<string, unknown> {
    const mapped = mapMessages(request.messages, {
      providerId: this.id,
      model: request.model
    })
    const isClaude = isClaudeModel(request.model)
    /** Claude refuses a history with tool calls in it once the tools are gone. */
    const tools =
      request.tool_choice === "none" && !isClaude
        ? undefined
        : request.tools?.map(mapTool)
    const policy = this.resolveThinkingPolicy(request)
    const thinkingBudget = Math.max(
      1024,
      Math.floor(requestedOutputTokens(request) / 2)
    )
    const thinks = policy.thinkEnabled || policy.adaptiveThinking
    return {
      model: request.model,
      messages: mapped.messages,
      system: mapped.system?.map((text, index) =>
        index === 0
          ? { type: "text", text, cache_control: { type: "ephemeral" } }
          : { type: "text", text }
      ),
      stream: true,
      max_tokens: this.getOutputTokenLimit(request),
      thinking: this.resolveThinkingField(policy, thinkingBudget),
      output_config: policy.explicitEffort
        ? { effort: policy.explicitEffort }
        : undefined,
      temperature:
        thinks ||
        request.temperature === undefined ||
        (isClaude && !claudeTakesTemperature(request.model))
          ? undefined
          : Math.min(1, Math.max(0, request.temperature)),
      /** Claude takes one sampling setting or the other, never both. */
      top_p: thinks || isClaude ? undefined : request.top_p,
      stop_sequences: request.stop,
      tools: tools?.length ? tools : undefined,
      tool_choice: tools?.length
        ? {
            type:
              request.tool_choice === "none"
                ? "none"
                : /** Models that refuse sampling settings refuse this too. */
                  request.tool_choice === "required" &&
                    (!isClaude || claudeTakesTemperature(request.model))
                  ? "any"
                  : "auto"
          }
        : undefined
    }
  }

  async streamChat(
    request: ChatRequest,
    onChunk: (chunk: ChatStreamMessage) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const response = await fetch(`${this.baseUrl}/messages`, {
      cache: "no-store",
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildStreamBody(request)),
      signal
    }).catch((error) =>
      throwProviderConnectionError(error, {
        providerId: this.id,
        providerName: this.config.name,
        model: request.model,
        baseUrl: this.baseUrl
      })
    )
    if (!response.ok) await this.responseError(response, request.model)
    await this.processSSE(response, onChunk, Date.now(), request.model)
  }

  private async processSSE(
    response: Response,
    onChunk: (chunk: ChatStreamMessage) => void,
    startTime: number,
    model: string
  ): Promise<void> {
    const reader = response.body?.getReader()
    if (!reader) {
      throw createAppError("Response body is null", {
        kind: "provider",
        providerId: this.id
      })
    }

    const decoder = new TextDecoder()
    const toolBlocks = new Map<
      number,
      { id: string; name: string; input: string }
    >()
    const contentBlocks = new Map<number, AnthropicContentBlock>()
    let buffer = ""
    let inputTokens: number | undefined
    let cachedTokens: number | undefined
    let outputTokens: number | undefined
    let emittedDone = false

    const replayArtifact = () => {
      const blocks = [...contentBlocks.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, block]) => block)
      const hasReasoning = blocks.some(
        (block) =>
          block.type === "thinking" || block.type === "redacted_thinking"
      )
      return hasReasoning
        ? createProviderReplayArtifact("anthropic", this.id, model, blocks)
        : undefined
    }

    let truncated = false
    const emitDone = () => {
      if (emittedDone) return
      emittedDone = true
      const toolCalls: ToolCall[] = [...toolBlocks.values()].map((block) => {
        let args: Record<string, unknown> = {}
        try {
          const parsed = block.input ? JSON.parse(block.input) : {}
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>
          }
        } catch {
          // Malformed model JSON becomes empty args; registry validation
          // returns a model-visible tool error instead of crashing the turn.
        }
        return {
          id: block.id,
          name: block.name,
          arguments: args
        }
      })
      for (const [index, tool] of toolBlocks) {
        let input: Record<string, unknown> = {}
        try {
          const parsed = tool.input ? JSON.parse(tool.input) : {}
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            input = parsed as Record<string, unknown>
          }
        } catch {
          // The normalized tool call below intentionally uses the same empty
          // input fallback so replay and execution cannot diverge.
        }
        contentBlocks.set(index, {
          ...contentBlocks.get(index),
          type: "tool_use",
          id: tool.id,
          name: tool.name,
          input
        })
      }
      const artifact = replayArtifact()
      if (toolCalls.length) {
        onChunk({ toolCalls, replayArtifact: artifact, done: false })
      }
      onChunk({
        done: true,
        replayArtifact: artifact,
        metrics: {
          total_duration: (Date.now() - startTime) * 1_000_000,
          prompt_eval_count: inputTokens,
          prompt_cached_count: cachedTokens,
          eval_count: outputTokens,
          ...(truncated ? { truncated } : {})
        }
      })
    }

    const parseEvent = (line: string): AnthropicStreamEvent | null => {
      const trimmed = line.trim()
      if (!trimmed.startsWith("data: ")) return null
      try {
        const parsed = AnthropicStreamEventSchema.safeParse(
          JSON.parse(trimmed.slice(6))
        )
        if (!parsed.success) {
          logger.warn(
            "Ignored invalid Anthropic SSE event",
            "AnthropicProvider"
          )
          return null
        }
        return parsed.data
      } catch (error) {
        logger.warn(
          "Failed to parse Anthropic SSE event",
          "AnthropicProvider",
          {
            error
          }
        )
        return null
      }
    }

    const throwStreamError = (event: AnthropicStreamEvent): void => {
      if (event.type !== "error") return
      const statuses: Record<string, number> = {
        invalid_request_error: 400,
        authentication_error: 401,
        permission_error: 403,
        not_found_error: 404,
        request_too_large: 413,
        rate_limit_error: 429,
        api_error: 500,
        overloaded_error: 529
      }
      const status = statuses[event.error?.type ?? ""]
      const message =
        event.error?.message || "Anthropic stream returned an error."
      const classification = classifyProviderError(
        status,
        message,
        this.baseUrl
      )
      throw createAppError(message, {
        kind: "provider",
        status,
        providerId: this.id,
        providerName: this.config.name,
        model,
        baseUrl: this.baseUrl,
        retryable: status !== undefined && isRetryableProviderStatus(status),
        code: classification.code,
        messageKey: providerErrorMessageKey(classification.code, { status }),
        phase: "read-stream",
        recoveryAction: classification.recoveryAction,
        userMessage:
          status !== undefined
            ? providerErrorUserMessage(status, {
                baseUrl: this.baseUrl,
                providerName: this.config.name,
                model,
                reason: classification.reason
              })
            : classification.reason
              ? `${this.config.name} reported an error while generating the response. ${classification.reason}`
              : `${this.config.name} reported an error while generating the response. Check its server logs and configuration.`,
        debug: event.error
      })
    }

    const handleContentBlockStart = (event: AnthropicStreamEvent): void => {
      if (
        event.type !== "content_block_start" ||
        typeof event.index !== "number"
      )
        return
      const block = event.content_block
      if (!block?.type) return
      if (block.type === "tool_use") {
        const id = block.id || createToolCallId()
        toolBlocks.set(event.index, {
          id,
          name: block.name || "",
          input: ""
        })
        contentBlocks.set(event.index, {
          ...block,
          type: "tool_use",
          id,
          name: block.name || "",
          input: block.input || {}
        })
        return
      }
      if (block.type === "thinking") {
        contentBlocks.set(event.index, {
          ...block,
          type: "thinking",
          thinking: block.thinking || "",
          signature: block.signature || ""
        })
        return
      }
      if (
        block.type === "redacted_thinking" &&
        typeof block.data === "string"
      ) {
        contentBlocks.set(event.index, {
          ...block,
          type: "redacted_thinking",
          data: block.data
        })
        return
      }
      if (block.type === "text") {
        contentBlocks.set(event.index, {
          ...block,
          type: "text",
          text: block.text || ""
        })
        return
      }
      contentBlocks.set(event.index, { ...block })
    }

    const appendTextDelta = (event: AnthropicStreamEvent): boolean => {
      if (event.delta?.type !== "text_delta" || !event.delta.text) return false
      if (typeof event.index === "number") {
        const block = contentBlocks.get(event.index)
        if (block?.type === "text") {
          block.text = `${String(block.text)}${event.delta.text}`
        }
      }
      onChunk({ delta: event.delta.text, done: false })
      return true
    }

    const appendThinkingDelta = (event: AnthropicStreamEvent): boolean => {
      if (event.delta?.type !== "thinking_delta" || !event.delta.thinking)
        return false
      if (typeof event.index === "number") {
        const block = contentBlocks.get(event.index)
        if (block?.type === "thinking") {
          block.thinking = `${String(block.thinking)}${event.delta.thinking}`
        }
      }
      onChunk({ thinkingDelta: event.delta.thinking, done: false })
      return true
    }

    const appendSignatureDelta = (event: AnthropicStreamEvent): boolean => {
      if (
        event.delta?.type !== "signature_delta" ||
        !event.delta.signature ||
        typeof event.index !== "number"
      ) {
        return false
      }
      const block = contentBlocks.get(event.index)
      if (block?.type === "thinking") {
        block.signature = `${String(block.signature)}${event.delta.signature}`
      }
      return true
    }

    const appendToolInputDelta = (event: AnthropicStreamEvent): void => {
      if (
        event.delta?.type !== "input_json_delta" ||
        typeof event.index !== "number"
      )
        return
      const block = toolBlocks.get(event.index)
      if (block) block.input += event.delta.partial_json || ""
    }

    const handleContentBlockDelta = (event: AnthropicStreamEvent): void => {
      if (event.type !== "content_block_delta") return
      if (appendTextDelta(event)) return
      if (appendThinkingDelta(event)) return
      if (appendSignatureDelta(event)) return
      appendToolInputDelta(event)
    }

    const processLine = (line: string): void => {
      const event = parseEvent(line)
      if (!event) return
      throwStreamError(event)
      if (
        event.type === "message_delta" &&
        event.delta?.stop_reason === "refusal"
      ) {
        throwProviderRefusal({
          providerId: this.id,
          providerName: this.config.name,
          model
        })
      }
      if (
        event.type === "message_delta" &&
        (event.delta?.stop_reason === "max_tokens" ||
          event.delta?.stop_reason === "model_context_window_exceeded")
      ) {
        truncated = true
      }
      if (event.type === "message_start") {
        const usage = event.message?.usage
        cachedTokens = usage?.cache_read_input_tokens
        inputTokens =
          usage?.input_tokens === undefined
            ? undefined
            : usage.input_tokens +
              (usage.cache_read_input_tokens ?? 0) +
              (usage.cache_creation_input_tokens ?? 0)
        outputTokens = event.message?.usage?.output_tokens
        return
      }
      handleContentBlockStart(event)
      handleContentBlockDelta(event)
      if (
        event.type === "message_delta" &&
        typeof event.usage?.output_tokens === "number"
      ) {
        outputTokens = event.usage.output_tokens
      }
      if (event.type === "message_stop") emitDone()
    }

    try {
      while (true) {
        const { done, value } = await readProviderStreamChunk(reader, {
          providerId: this.id,
          providerName: this.config.name,
          model,
          baseUrl: this.baseUrl
        })
        if (done) {
          if (buffer.trim()) processLine(buffer)
          emitDone()
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() || ""
        for (const line of lines) processLine(line)
      }
    } finally {
      reader.releaseLock()
    }
  }

  async getModelDetails(_model?: string, _signal?: AbortSignal): Promise<null> {
    return null
  }

  async getEmbeddingSupport(): Promise<EmbeddingSupport> {
    return {
      supported: false,
      mode: "none",
      notes: "Anthropic does not expose an embeddings endpoint."
    }
  }
}
