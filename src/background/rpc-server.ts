import {
  RPC_PROTOCOL_VERSION,
  RPC_RESPONSE_MESSAGE_TYPE,
  RpcCancellationEnvelopeSchema,
  RpcErrorCode,
  type RpcErrorPayload,
  RpcMethod,
  RpcRequestEnvelopeSchema,
  type RpcResponseEnvelope
} from "@ollama-client/contracts/rpc"
import { CancellationRegistry } from "@ollama-client/runtime-core/cancellation"
import { classifyRuntimeSender } from "@ollama-client/runtime-core/runtime-sender"
import type { Runtime } from "webextension-polyfill"
import { EmbeddingService } from "@/application/embeddings/embedding-service"
import { readPagePassages } from "@/application/embeddings/page-passages"
import { toggleCloudModels } from "@/application/models/cloud-models"
import {
  checkEmbeddingModelExists,
  prepareEmbeddingModel
} from "@/background/handlers/handle-embedding-download"
import { estimateToolTokens } from "@/background/lib/estimate-tool-tokens"
import { primeChatPrompt } from "@/background/lib/prime-chat-prompt"
import { resolveContextLengthHint } from "@/background/lib/resolve-model-tools"
import { recordDiagnosticEvent } from "@/lib/diagnostics/diagnostic-recorder"
import { DiagnosticsService } from "@/lib/diagnostics/diagnostics-service"
import { generateBundledEmbedding } from "@/lib/embeddings/native/client"
import { BUNDLED_MODEL } from "@/lib/embeddings/native/constants"
import {
  nativeEmbeddingStatus,
  requestNativeEmbeddingCommand
} from "@/lib/embeddings/native/migration"
import { chooseBundledWorkers } from "@/lib/embeddings/native/pool-size"
import { readNativeIndexState } from "@/lib/embeddings/native/state"
import {
  generateInNativeWorker,
  rankInNativeWorker
} from "@/lib/embeddings/native/worker-client"
import { isAppError } from "@/lib/error-utils"
import { IngestionService } from "@/lib/ingestion/ingestion-service"
import { logger } from "@/lib/logger"
import { browserModelAvailability } from "@/lib/providers/browser-built-in/bridge"
import { ProviderManager } from "@/lib/providers/manager"
import { ModelRpcService } from "@/lib/providers/model-rpc-service"
import { ProviderRpcService } from "@/lib/providers/provider-rpc-service"
import { ProviderId } from "@/lib/providers/types"
import type { RpcMap, RpcRequest, RpcResponse } from "@/protocol/rpc-map"
import { RPC_METHOD_DEFINITIONS } from "@/protocol/rpc-registry"

const RPC_DEADLINE_ABORT_REASON = new DOMException(
  "RPC deadline expired",
  "AbortError"
)

/** Loaded on first use: settings pages are the only callers. */
let connectorServiceInstance:
  | ReturnType<
      typeof import("@/lib/connectors/connector-service").createConnectorService
    >
  | undefined
const connectorService = async () => {
  if (connectorServiceInstance) return connectorServiceInstance
  const [{ createConnectorService }, { BUILT_IN_TOOL_NAMES }] =
    await Promise.all([
      import("@/lib/connectors/connector-service"),
      import("@/lib/tools/built-in-tool-names")
    ])
  connectorServiceInstance = createConnectorService({
    reserved: BUILT_IN_TOOL_NAMES
  })
  return connectorServiceInstance
}

type RpcHandlers = {
  [M in RpcMethod]: (
    request: RpcRequest<M>,
    signal: AbortSignal
  ) => Promise<RpcResponse<M>>
}

const handlers = {
  [RpcMethod.BrowserModelStatus]: async (_request, signal) => ({
    availability: await browserModelAvailability(signal),
    enabled:
      (await ProviderManager.getProviderConfig(ProviderId.BROWSER))?.enabled ??
      false
  }),
  /** Firefox only: in Chromium the offscreen document answers this. */
  [RpcMethod.EmbeddingsNativeGenerate]: async (request, signal) => {
    chooseBundledWorkers(request.workers ?? 0)
    return {
      embedding: await generateInNativeWorker(request.text, {
        signal,
        background: request.background
      })
    }
  },
  [RpcMethod.EmbeddingsNativeRank]: async (request, signal) => {
    chooseBundledWorkers(request.workers ?? 0)
    return {
      scores: await rankInNativeWorker(request.query, request.passages, {
        signal,
        budgetMs: request.budgetMs
      })
    }
  },
  [RpcMethod.EmbeddingsNativeStatus]: async () => nativeEmbeddingStatus(),
  [RpcMethod.EmbeddingsIndexMessages]: async (request, signal) => {
    signal.throwIfAborted()
    const { enqueueMessageIndexing } =
      await import("@/application/embeddings/message-indexer")
    signal.throwIfAborted()
    await enqueueMessageIndexing(request.messageIds ?? [], {
      rebuild: request.rebuild
    })
    return { queued: true }
  },
  [RpcMethod.EmbeddingsNativeCommand]: async (request, signal) =>
    requestNativeEmbeddingCommand(request.action, signal),
  [RpcMethod.ProvidersList]: async (request) =>
    ProviderRpcService.list(request),
  [RpcMethod.ProvidersTestConnection]: async (request, signal) =>
    ProviderRpcService.testConnection(request, signal),
  [RpcMethod.ProvidersListModels]: async (request, signal) =>
    ProviderRpcService.listModels(request, signal),
  [RpcMethod.ProvidersToggleCloudModels]: async (_request, signal) =>
    toggleCloudModels(signal),
  [RpcMethod.ProvidersUpsert]: async (request, signal) =>
    ProviderRpcService.upsert(request, signal),
  [RpcMethod.ProvidersSetEnabled]: async (request, signal) =>
    ProviderRpcService.setEnabled(request, signal),
  [RpcMethod.ProvidersRemove]: async (request) =>
    ProviderRpcService.remove(request),
  [RpcMethod.ProvidersProbeModelCapabilities]: async (request, signal) =>
    ProviderRpcService.probeModelCapabilities(request, signal),
  [RpcMethod.ProvidersIcons]: async (request, signal) =>
    ProviderRpcService.icons(request, signal),
  [RpcMethod.ModelsGetDetails]: async (request, signal) =>
    ModelRpcService.getDetails(request, signal),
  [RpcMethod.ModelsEstimateToolTokens]: async (request, signal) =>
    estimateToolTokens(request, signal),
  [RpcMethod.ModelsListLoaded]: async (request, signal) =>
    ModelRpcService.listLoaded(request, signal),
  [RpcMethod.ModelsUnload]: async (request, signal) =>
    ModelRpcService.unload(request, signal),
  [RpcMethod.ModelsDelete]: async (request, signal) =>
    ModelRpcService.delete(request, signal),
  [RpcMethod.ModelsWarmup]: async (request, signal) =>
    ModelRpcService.warmup(request, signal, () =>
      resolveContextLengthHint(request.model, request.providerId, signal)
    ),
  [RpcMethod.ModelsPrimePrompt]: async (request, signal) =>
    primeChatPrompt(request, signal),
  [RpcMethod.ModelsSearchLibrary]: async (request, signal) =>
    ModelRpcService.searchLibrary(request, signal),
  [RpcMethod.ModelsGetLibraryVariants]: async (request, signal) =>
    ModelRpcService.getLibraryVariants(request, signal),
  [RpcMethod.EmbeddingsCheckModel]: async (request, signal) => {
    if (
      request.model === BUNDLED_MODEL ||
      (!request.model && (await readNativeIndexState()).mode === "bundled")
    )
      return { exists: true, status: "available" as const, canDownload: false }
    return checkEmbeddingModelExists(request.model, request.providerId, signal)
  },
  [RpcMethod.EmbeddingsPrepareModel]: async (request, signal) => {
    if (
      request.model === BUNDLED_MODEL ||
      (!request.model && (await readNativeIndexState()).mode === "bundled")
    ) {
      await generateBundledEmbedding("", { signal })
      return { ready: true, prepared: true }
    }
    return prepareEmbeddingModel(request, signal)
  },
  [RpcMethod.EmbeddingsGenerate]: async (request, signal) => {
    const result = await EmbeddingService.generate(
      request.text,
      request.model,
      undefined,
      {
        signal
      }
    )
    if ("error" in result) {
      return {
        ok: false as const,
        error: result.failure?.userMessage ?? "Embedding generation failed",
        ...(result.code ? { code: result.code } : {})
      }
    }
    return { ok: true as const, ...result }
  },
  [RpcMethod.EmbeddingsReadPage]: ({ texts }, signal) =>
    readPagePassages(texts, signal),
  [RpcMethod.IngestionSubmit]: async (request) =>
    IngestionService.submit(request),
  [RpcMethod.IngestionGet]: async (request) =>
    IngestionService.get(request.jobId, request.omitResult),
  [RpcMethod.IngestionCancel]: async (request) =>
    IngestionService.cancel(request.jobId),
  [RpcMethod.IngestionAck]: async (request) =>
    IngestionService.acknowledge(request.jobId, request.unclaimedOnly),
  [RpcMethod.ModelPullSubmit]: async (request) => {
    const { ModelPullService } = await import("@/background/model-pull-runtime")
    return ModelPullService.submit(request)
  },
  [RpcMethod.ModelPullGet]: async (request) => {
    const { ModelPullService } = await import("@/background/model-pull-runtime")
    return ModelPullService.get(request.jobId)
  },
  [RpcMethod.ModelPullCancel]: async (request) => {
    const { ModelPullService } = await import("@/background/model-pull-runtime")
    return ModelPullService.cancel(request.jobId)
  },
  [RpcMethod.ModelPullListActive]: async () => {
    const { ModelPullService } = await import("@/background/model-pull-runtime")
    return ModelPullService.listActive()
  },
  [RpcMethod.DiagnosticsRun]: async (_request, signal) =>
    DiagnosticsService.run(signal, { force: true }),
  [RpcMethod.DiagnosticsGetBundle]: async (request, signal) =>
    DiagnosticsService.getBundle(signal, request.sessionId),
  [RpcMethod.DiagnosticsClear]: async () => DiagnosticsService.clear(),
  [RpcMethod.SessionsDelete]: async (request) => {
    const { deleteSessionData } = await import("@/background/session-delete")
    return deleteSessionData(request)
  },
  [RpcMethod.SessionsDeleteMessage]: async (request) => {
    const { deleteMessageData } = await import("@/background/session-delete")
    return deleteMessageData(request)
  },
  [RpcMethod.ConnectorsList]: async () => (await connectorService()).list(),
  [RpcMethod.ConnectorsSave]: async (request) =>
    (await connectorService()).save(request.connector),
  [RpcMethod.ConnectorsRemove]: async (request) =>
    (await connectorService()).remove(request.id),
  [RpcMethod.ConnectorsRefresh]: async (request, signal) =>
    (await connectorService()).refresh(request.id, signal),
  [RpcMethod.ConnectorsSetTool]: async (request) =>
    (await connectorService()).setTool(request),
  [RpcMethod.ConnectorsSetEnabled]: async (request) =>
    (await connectorService()).setEnabled(request),
  [RpcMethod.ConnectorsSyncBridge]: async (request, signal) =>
    (await connectorService()).syncBridge(request, signal)
} satisfies RpcHandlers

const activeRequests = new CancellationRegistry<AbortController>()

const supportCode = (code: RpcErrorCode, requestId: string): string =>
  `OLC-RPC-${code.replaceAll("_", "-").toUpperCase()}-${requestId.slice(0, 8).toUpperCase()}`

const rpcError = (
  code: RpcErrorCode,
  requestId: string,
  options: Partial<RpcErrorPayload> = {}
): RpcErrorPayload => ({
  code,
  status: options.status ?? 500,
  fallbackMessage:
    options.fallbackMessage ??
    "Something in the extension went wrong. Reload the extension and retry.",
  supportCode: supportCode(code, requestId),
  ...(options.messageKey && { messageKey: options.messageKey }),
  ...(options.messageParams && { messageParams: options.messageParams }),
  ...(options.retryable !== undefined && { retryable: options.retryable }),
  ...(options.retryAfterMs !== undefined && {
    retryAfterMs: options.retryAfterMs
  }),
  ...(options.providerId && { providerId: options.providerId })
})

const normalizeRpcError = (
  error: unknown,
  requestId: string
): RpcErrorPayload => {
  if (!isAppError(error)) {
    return rpcError(RpcErrorCode.Internal, requestId, {
      status: 500,
      fallbackMessage:
        "Something in the extension went wrong. Reload the extension and retry.",
      messageKey: "errors.rpc.internal"
    })
  }
  /*
   * `not_found` means a stored provider config is gone. A 404 the provider
   * itself answered says the base URL or model is wrong, and telling the user
   * their provider "isn't set up any more" would send them the wrong way.
   */
  const code =
    error.kind === "validation"
      ? RpcErrorCode.InvalidRequest
      : error.messageKey === "errors.rpc.not_found"
        ? RpcErrorCode.NotFound
        : RpcErrorCode.ProviderFailed
  const upstreamNotFound =
    code === RpcErrorCode.ProviderFailed && error.status === 404
  return rpcError(code, requestId, {
    status: error.status ?? (code === RpcErrorCode.InvalidRequest ? 400 : 500),
    fallbackMessage:
      error.userMessage ??
      (upstreamNotFound
        ? "The provider answered, but not with what was asked for. Check the base URL and model name."
        : "The provider request failed"),
    messageKey:
      error.messageKey ??
      (error.userMessage
        ? undefined
        : upstreamNotFound
          ? "errors.rpc.upstream_not_found"
          : `errors.rpc.${code}`),
    messageParams: error.messageParams,
    retryable: error.retryable,
    retryAfterMs: error.retryAfterMs,
    providerId: error.providerId
  })
}

const response = <T>(
  requestId: string,
  value: { ok: true; result: T } | { ok: false; error: RpcErrorPayload }
): RpcResponseEnvelope<T> => ({
  type: RPC_RESPONSE_MESSAGE_TYPE,
  version: RPC_PROTOCOL_VERSION,
  requestId,
  ...value
})

const requestIdFromUnknownEnvelope = (rawMessage: unknown): string => {
  if (!rawMessage || typeof rawMessage !== "object") return crypto.randomUUID()
  if (
    !("requestId" in rawMessage) ||
    typeof rawMessage.requestId !== "string"
  ) {
    return crypto.randomUUID()
  }
  return RpcRequestEnvelopeSchema.shape.requestId.safeParse(
    rawMessage.requestId
  ).success
    ? rawMessage.requestId
    : crypto.randomUUID()
}

export const handleRpcCancellation = (
  rawMessage: unknown,
  sender: Runtime.MessageSender,
  extensionId: string,
  extensionUrlPrefix: string,
  sendResponse: (value: unknown) => void
): void => {
  const parsed = RpcCancellationEnvelopeSchema.safeParse(rawMessage)
  const source = classifyRuntimeSender(sender, extensionId, extensionUrlPrefix)
  if (!parsed.success || source !== "extension-page") {
    sendResponse({ success: false })
    return
  }

  const controller = activeRequests.get(parsed.data.requestId)
  controller?.abort(
    parsed.data.reason === "deadline" ? RPC_DEADLINE_ABORT_REASON : undefined
  )
  sendResponse({ success: true, cancelled: Boolean(controller) })
}

type ValidatedRpcRequest = {
  requestId: string
  method: RpcMethod
  request: unknown
  definition: (typeof RPC_METHOD_DEFINITIONS)[RpcMethod]
  source: string
}

const validateRpcRequest = (
  rawMessage: unknown,
  sender: Runtime.MessageSender,
  extensionId: string,
  extensionUrlPrefix: string,
  sendResponse: (value: unknown) => void
): ValidatedRpcRequest | null => {
  const parsedEnvelope = RpcRequestEnvelopeSchema.safeParse(rawMessage)
  const unsafeRequestId = requestIdFromUnknownEnvelope(rawMessage)
  if (!parsedEnvelope.success) {
    sendResponse(
      response(unsafeRequestId, {
        ok: false,
        error: rpcError(RpcErrorCode.InvalidRequest, unsafeRequestId, {
          status: 400,
          fallbackMessage: "The RPC envelope was invalid",
          messageKey: "errors.rpc.invalid_request"
        })
      })
    )
    return null
  }

  const { requestId, method, request } = parsedEnvelope.data
  const definition = RPC_METHOD_DEFINITIONS[method]
  const source = classifyRuntimeSender(sender, extensionId, extensionUrlPrefix)
  if (!definition.allowedSources.includes(source as "extension-page")) {
    sendResponse(
      response(requestId, {
        ok: false,
        error: rpcError(RpcErrorCode.Forbidden, requestId, {
          status: 403,
          fallbackMessage: "This RPC method is not allowed from this context",
          messageKey: "errors.rpc.forbidden"
        })
      })
    )
    return null
  }

  const parsedRequest = definition.request.safeParse(request)
  if (!parsedRequest.success) {
    sendResponse(
      response(requestId, {
        ok: false,
        error: rpcError(RpcErrorCode.InvalidRequest, requestId, {
          status: 400,
          fallbackMessage: "The RPC request payload was invalid",
          messageKey: "errors.rpc.invalid_request"
        })
      })
    )
    return null
  }

  if (activeRequests.has(requestId)) {
    sendResponse(
      response(requestId, {
        ok: false,
        error: rpcError(RpcErrorCode.InvalidRequest, requestId, {
          status: 409,
          fallbackMessage: "The RPC request id is already active",
          messageKey: "errors.rpc.invalid_request"
        })
      })
    )
    return null
  }

  return {
    requestId,
    method,
    request: parsedRequest.data,
    definition,
    source
  }
}

export const handleRpcRequest = async (
  rawMessage: unknown,
  sender: Runtime.MessageSender,
  extensionId: string,
  extensionUrlPrefix: string,
  sendResponse: (value: unknown) => void
): Promise<void> => {
  const startedAt = performance.now()
  const validated = validateRpcRequest(
    rawMessage,
    sender,
    extensionId,
    extensionUrlPrefix,
    sendResponse
  )
  if (!validated) return

  const { requestId, method, request, definition, source } = validated

  const controller = new AbortController()
  activeRequests.set(requestId, controller)
  const serverTimeoutId =
    definition.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          controller.abort(RPC_DEADLINE_ABORT_REASON)
        }, definition.timeoutMs)

  let status = "success"
  let errorCode: RpcErrorCode | undefined
  let diagnosticSupportCode: string | undefined
  try {
    const handler = handlers[method] as (
      value: unknown,
      signal: AbortSignal
    ) => Promise<RpcMap[RpcMethod]["response"]>
    const result = await handler(request, controller.signal)
    const parsedResult = definition.response.safeParse(result)
    if (!parsedResult.success) {
      throw new Error(`RPC handler returned invalid data for ${method}`)
    }
    sendResponse(response(requestId, { ok: true, result: parsedResult.data }))
  } catch (error) {
    const cancelled = controller.signal.aborted
    status =
      cancelled && controller.signal.reason !== RPC_DEADLINE_ABORT_REASON
        ? "cancelled"
        : "error"
    const normalized = cancelled
      ? rpcError(RpcErrorCode.Timeout, requestId, {
          status: 408,
          fallbackMessage:
            "The extension didn't respond in time. Retry; if it keeps happening, reload the extension.",
          messageKey: "errors.rpc.timeout",
          retryable: true
        })
      : normalizeRpcError(error, requestId)
    errorCode = normalized.code
    diagnosticSupportCode = normalized.supportCode
    sendResponse(response(requestId, { ok: false, error: normalized }))
    if (!cancelled) {
      logger.error("RPC request failed", "RpcServer", {
        requestId,
        method,
        code: normalized.code,
        supportCode: normalized.supportCode
      })
    }
  } finally {
    if (serverTimeoutId !== undefined) clearTimeout(serverTimeoutId)
    if (activeRequests.get(requestId) === controller) {
      activeRequests.clear(requestId)
    }
    logger.info("RPC request completed", "RpcServer", {
      requestId,
      method,
      source,
      status,
      errorCode,
      durationMs: Math.max(0, performance.now() - startedAt)
    })
    if (method !== RpcMethod.DiagnosticsClear && status === "error") {
      await recordDiagnosticEvent({
        level: "error",
        code: errorCode ? `RPC_${errorCode.toUpperCase()}` : "RPC_COMPLETED",
        operation: method,
        surface: "background",
        requestId,
        durationMs: Math.max(0, performance.now() - startedAt),
        ...(diagnosticSupportCode && { supportCode: diagnosticSupportCode }),
        ...(errorCode && { metadata: { errorCode } })
      }).catch(() => undefined)
    }
  }
}
