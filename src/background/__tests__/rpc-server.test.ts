import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordDiagnostic: vi.fn().mockResolvedValue(undefined),
  list: vi.fn(),
  testConnection: vi.fn(),
  listModels: vi.fn(),
  upsert: vi.fn(),
  remove: vi.fn(),
  probeModelCapabilities: vi.fn(),
  checkEmbeddingModelExists: vi.fn(),
  prepareEmbeddingModel: vi.fn(),
  generateEmbedding: vi.fn(),
  generateInNativeWorker: vi.fn(),
  info: vi.fn(),
  error: vi.fn()
}))

vi.mock("@/lib/diagnostics/diagnostic-recorder", () => ({
  recordDiagnosticEvent: mocks.recordDiagnostic
}))

vi.mock("@/lib/providers/provider-rpc-service", () => ({
  ProviderRpcService: {
    list: mocks.list,
    testConnection: mocks.testConnection,
    listModels: mocks.listModels,
    upsert: mocks.upsert,
    remove: mocks.remove,
    probeModelCapabilities: mocks.probeModelCapabilities
  }
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: mocks.info,
    error: mocks.error
  }
}))

vi.mock("@/background/handlers/handle-embedding-download", () => ({
  checkEmbeddingModelExists: mocks.checkEmbeddingModelExists,
  prepareEmbeddingModel: mocks.prepareEmbeddingModel
}))

vi.mock("@/application/embeddings/embedding-service", () => ({
  EmbeddingService: { generate: mocks.generateEmbedding }
}))

vi.mock("@/lib/embeddings/native/worker-client", () => ({
  generateInNativeWorker: mocks.generateInNativeWorker
}))

import {
  RPC_CANCEL_MESSAGE_TYPE,
  RPC_PROTOCOL_VERSION,
  RPC_REQUEST_MESSAGE_TYPE,
  RpcErrorCode,
  RpcMethod
} from "@ollama-client/contracts/rpc"
import {
  handleRpcCancellation,
  handleRpcRequest
} from "@/background/rpc-server"
import { bundledPoolSize } from "@/lib/embeddings/native/pool-size"
import { createAppError } from "@/lib/error-utils"
import { IngestionService } from "@/lib/ingestion/ingestion-service"
import { setPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import { SETTINGS } from "@/lib/storage/settings"

const extensionId = "test-extension-id"
const extensionPrefix = "chrome-extension://test-extension-id/"
const extensionSender = {
  id: extensionId,
  url: `${extensionPrefix}options.html`
}
const request = (method: RpcMethod, payload: unknown) => ({
  type: RPC_REQUEST_MESSAGE_TYPE,
  version: RPC_PROTOCOL_VERSION,
  requestId: crypto.randomUUID(),
  method,
  request: payload
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue({ providers: [] })
  mocks.testConnection.mockResolvedValue({
    providerId: "ollama",
    reachable: true,
    modelCount: 1,
    modelListSupported: true,
    latencyMs: 4
  })
  mocks.listModels.mockResolvedValue({ models: [], failures: [] })
  mocks.upsert.mockResolvedValue({
    provider: {
      id: "custom:openai:test",
      type: "openai",
      enabled: true,
      name: "Test",
      hasApiKey: false
    }
  })
  mocks.remove.mockResolvedValue({ removedProviderId: "custom:openai:test" })
  mocks.probeModelCapabilities.mockResolvedValue({
    toolCalling: true,
    probedAt: 1
  })
  mocks.checkEmbeddingModelExists.mockResolvedValue({ exists: true })
  mocks.prepareEmbeddingModel.mockResolvedValue({
    ready: true,
    prepared: false
  })
  mocks.generateEmbedding.mockResolvedValue({
    embedding: [0.1, 0.2],
    model: "embed-model",
    providerId: "ollama"
  })
})

afterEach(() => vi.useRealTimers())

describe("RPC server", () => {
  it("runs the bundled model with the workers the user chose", async () => {
    const vector = Array.from({ length: 384 }, () => 0)
    mocks.generateInNativeWorker.mockResolvedValue(vector)
    const embed = (payload: object) =>
      handleRpcRequest(
        request(RpcMethod.EmbeddingsNativeGenerate, payload),
        extensionSender,
        extensionId,
        extensionPrefix,
        vi.fn()
      )
    await embed({ text: "bread", background: true, workers: 4 })
    expect(bundledPoolSize()).toBe(4)
    await embed({ text: "bread" })
    expect(bundledPoolSize()).toBe(2)
  })

  it("saves the cloud toggle in the background without fetching a catalog", async () => {
    const reply = vi.fn()
    await handleRpcRequest(
      request(RpcMethod.ProvidersToggleCloudModels, {}),
      extensionSender,
      extensionId,
      extensionPrefix,
      reply
    )
    expect(setPlasmoStoredValue).toHaveBeenCalledWith(
      SETTINGS.OLLAMA_CLOUD_MODELS.key,
      true
    )
    expect(mocks.listModels).not.toHaveBeenCalled()
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        result: { enabled: true }
      })
    )
  })

  it("rejects cloud toggle payloads that try to choose the setting value", async () => {
    const reply = vi.fn()
    await handleRpcRequest(
      request(RpcMethod.ProvidersToggleCloudModels, { enabled: true }),
      extensionSender,
      extensionId,
      extensionPrefix,
      reply
    )
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: RpcErrorCode.InvalidRequest })
      })
    )
    expect(setPlasmoStoredValue).not.toHaveBeenCalled()
  })

  it("forwards unclaimed staging cleanup through the validated acknowledgement contract", async () => {
    const jobId = crypto.randomUUID()
    const release = vi
      .spyOn(IngestionService, "acknowledge")
      .mockResolvedValueOnce({ jobId, released: false })
    try {
      const reply = vi.fn()
      await handleRpcRequest(
        request(RpcMethod.IngestionAck, { jobId, unclaimedOnly: true }),
        extensionSender,
        extensionId,
        extensionPrefix,
        reply
      )
      expect(release).toHaveBeenCalledWith(jobId, true)
      expect(reply.mock.calls[0][0]).toMatchObject({
        ok: true,
        result: { jobId, released: false }
      })
    } finally {
      release.mockRestore()
    }
  })

  it("retains an actionable diagnostic when the client deadline wins the timer race", async () => {
    vi.useFakeTimers()
    mocks.testConnection.mockImplementation(
      (_request, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true
          })
        )
    )
    const envelope = request(RpcMethod.ProvidersTestConnection, {
      target: "stored",
      providerId: "ollama"
    })
    const reply = vi.fn()
    const pending = handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      reply
    )
    await vi.advanceTimersByTimeAsync(1)
    handleRpcCancellation(
      {
        type: RPC_CANCEL_MESSAGE_TYPE,
        version: RPC_PROTOCOL_VERSION,
        requestId: envelope.requestId,
        reason: "deadline"
      },
      extensionSender,
      extensionId,
      extensionPrefix,
      vi.fn()
    )
    await pending
    expect(reply.mock.calls[0][0]).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.Timeout }
    })
    expect(mocks.recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error", code: "RPC_TIMEOUT" })
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it("retains an actionable diagnostic for a server deadline", async () => {
    vi.useFakeTimers()
    mocks.testConnection.mockImplementation(
      (_request, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true
          })
        )
    )
    const pending = handleRpcRequest(
      request(RpcMethod.ProvidersTestConnection, {
        target: "stored",
        providerId: "ollama"
      }),
      extensionSender,
      extensionId,
      extensionPrefix,
      vi.fn()
    )
    await vi.advanceTimersByTimeAsync(120_000)
    await pending
    expect(mocks.recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error", code: "RPC_TIMEOUT" })
    )
  })

  it("validates and dispatches a typed provider request", async () => {
    const envelope = request(RpcMethod.ProvidersList, {})
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(mocks.recordDiagnostic).not.toHaveBeenCalled()
    expect(mocks.list).toHaveBeenCalledOnce()
    expect(sendResponse).toHaveBeenCalledWith({
      type: "app-rpc-response",
      version: 1,
      requestId: envelope.requestId,
      ok: true,
      result: { providers: [] }
    })
  })

  it("normalizes sparse provider models to the public wire shape", async () => {
    mocks.listModels.mockResolvedValue({
      models: [
        {
          name: "future-model",
          model: null,
          modified_at: null,
          size: 1,
          family: null,
          futureField: "provider-owned",
          details: {
            family: "future",
            families: null,
            quantization_level: null,
            futureDetail: true
          },
          capabilityHints: {
            modelType: null,
            contextLength: null,
            modalities: null,
            supportedParameters: null
          }
        }
      ],
      failures: []
    })
    const envelope = request(RpcMethod.ProvidersListModels, {})
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    const result = sendResponse.mock.calls[0][0].result
    expect(result.models[0]).toEqual({
      name: "future-model",
      model: "future-model",
      modified_at: "",
      size: 1,
      digest: "",
      details: {
        parent_model: "",
        format: "",
        family: "future",
        families: ["future"],
        parameter_size: "",
        quantization_level: ""
      }
    })
  })

  it("rejects malformed method payloads before invoking a handler", async () => {
    const envelope = request(RpcMethod.ProvidersListModels, {
      providerId: ""
    })
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(mocks.listModels).not.toHaveBeenCalled()
    expect(sendResponse.mock.calls[0][0]).toMatchObject({
      requestId: envelope.requestId,
      ok: false,
      error: { code: RpcErrorCode.InvalidRequest, status: 400 }
    })
  })

  it("rejects provider RPC from content scripts", async () => {
    const envelope = request(RpcMethod.ProvidersList, {})
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      {
        id: extensionId,
        tab: { id: 4 },
        url: "https://example.test"
      } as never,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(mocks.list).not.toHaveBeenCalled()
    expect(sendResponse.mock.calls[0][0]).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.Forbidden, status: 403 }
    })
  })

  it("dispatches capability probes only through the typed command", async () => {
    const envelope = request(RpcMethod.ProvidersProbeModelCapabilities, {
      providerId: "custom:openai:test",
      modelName: "tool-model"
    })
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(mocks.probeModelCapabilities).toHaveBeenCalledWith(
      {
        providerId: "custom:openai:test",
        modelName: "tool-model"
      },
      expect.anything()
    )
    expect(sendResponse.mock.calls[0][0]).toMatchObject({
      ok: true,
      result: { toolCalling: true, probedAt: 1 }
    })
  })

  it("passes request cancellation signals to embedding operations", async () => {
    const checkEnvelope = request(RpcMethod.EmbeddingsCheckModel, {
      model: "embed-model",
      providerId: "ollama"
    })
    await handleRpcRequest(
      checkEnvelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      vi.fn()
    )

    expect(mocks.checkEmbeddingModelExists).toHaveBeenCalledWith(
      "embed-model",
      "ollama",
      expect.any(AbortSignal)
    )

    const prepareEnvelope = request(RpcMethod.EmbeddingsPrepareModel, {
      model: "embed-model",
      providerId: "ollama"
    })
    await handleRpcRequest(
      prepareEnvelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      vi.fn()
    )

    expect(mocks.prepareEmbeddingModel).toHaveBeenCalledWith(
      { model: "embed-model", providerId: "ollama" },
      expect.any(AbortSignal)
    )
  })

  it("dispatches embedding generation through background service", async () => {
    const envelope = request(RpcMethod.EmbeddingsGenerate, {
      text: "hello",
      model: "embed-model"
    })
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(mocks.generateEmbedding).toHaveBeenCalledWith(
      "hello",
      "embed-model",
      undefined,
      { signal: expect.any(AbortSignal) }
    )
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        result: {
          ok: true,
          embedding: [0.1, 0.2],
          model: "embed-model",
          providerId: "ollama"
        }
      })
    )
  })

  it("does not expose embedding diagnostics when no safe message exists", async () => {
    mocks.generateEmbedding.mockResolvedValueOnce({
      error: "upstream echoed apiKey=private-value",
      code: "OLC-PROVIDER-HTTP"
    })
    const sendResponse = vi.fn()

    await handleRpcRequest(
      request(RpcMethod.EmbeddingsGenerate, {
        text: "hello",
        model: "embed-model"
      }),
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        result: {
          ok: false,
          error: "Embedding generation failed",
          code: "OLC-PROVIDER-HTTP"
        }
      })
    )
  })

  it("returns safe provider errors without logging upstream bodies", async () => {
    mocks.testConnection.mockRejectedValue(
      createAppError("upstream echoed apiKey=private-value", {
        kind: "provider",
        status: 401,
        providerId: "remote",
        userMessage: "Authentication failed"
      })
    )
    const envelope = request(RpcMethod.ProvidersTestConnection, {
      target: "stored",
      providerId: "remote"
    })
    const sendResponse = vi.fn()

    await handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    const serializedResponse = JSON.stringify(sendResponse.mock.calls[0][0])
    const serializedLogs = JSON.stringify([
      ...mocks.info.mock.calls,
      ...mocks.error.mock.calls
    ])
    expect(serializedResponse).toContain("Authentication failed")
    expect(serializedResponse).not.toContain("private-value")
    expect(serializedLogs).not.toContain("private-value")
  })

  it("does not describe an upstream 404 as a missing provider configuration", async () => {
    mocks.testConnection.mockRejectedValue(
      createAppError("Model list failed (404)", {
        kind: "provider",
        status: 404,
        providerId: "remote",
        userMessage:
          "Remote at https://example.test/v1 returned HTTP 404. Check the model name and the base URL."
      })
    )
    const sendResponse = vi.fn()

    await handleRpcRequest(
      request(RpcMethod.ProvidersTestConnection, {
        target: "stored",
        providerId: "remote"
      }),
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    const { error } = sendResponse.mock.calls[0][0]
    expect(error.fallbackMessage).toContain("returned HTTP 404")
    // The generic key would be shown in preference to the crafted message, and
    // it describes a different problem than the one the user has.
    expect(error.messageKey).toBeUndefined()
  })

  it("still carries a generic key when the failure has no crafted message", async () => {
    mocks.testConnection.mockRejectedValue(
      createAppError("Provider remote not found", {
        kind: "provider",
        status: 404,
        providerId: "remote"
      })
    )
    const sendResponse = vi.fn()

    await handleRpcRequest(
      request(RpcMethod.ProvidersTestConnection, {
        target: "stored",
        providerId: "remote"
      }),
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(sendResponse.mock.calls[0][0].error).toMatchObject({
      code: RpcErrorCode.ProviderFailed,
      messageKey: "errors.rpc.upstream_not_found"
    })
  })

  it("reserves not_found for a provider config that no longer exists", async () => {
    mocks.testConnection.mockRejectedValue(
      createAppError("Provider remote not found", {
        kind: "provider",
        status: 404,
        providerId: "remote",
        messageKey: "errors.rpc.not_found"
      })
    )
    const sendResponse = vi.fn()

    await handleRpcRequest(
      request(RpcMethod.ProvidersTestConnection, {
        target: "stored",
        providerId: "remote"
      }),
      extensionSender,
      extensionId,
      extensionPrefix,
      sendResponse
    )

    expect(sendResponse.mock.calls[0][0].error).toMatchObject({
      code: RpcErrorCode.NotFound,
      messageKey: "errors.rpc.not_found"
    })
  })

  it("aborts an active provider request when the client cancels", async () => {
    let receivedSignal: AbortSignal | undefined
    mocks.listModels.mockImplementation(
      async (_request: unknown, signal: AbortSignal) => {
        receivedSignal = signal
        await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new DOMException("Cancelled", "AbortError"))
          })
        })
        return { models: [], failures: [] }
      }
    )
    const envelope = request(RpcMethod.ProvidersListModels, {})
    const requestResponse = vi.fn()
    const pending = handleRpcRequest(
      envelope,
      extensionSender,
      extensionId,
      extensionPrefix,
      requestResponse
    )
    await vi.waitFor(() => expect(receivedSignal).toBeDefined())

    const cancellationResponse = vi.fn()
    handleRpcCancellation(
      {
        type: RPC_CANCEL_MESSAGE_TYPE,
        version: RPC_PROTOCOL_VERSION,
        requestId: envelope.requestId
      },
      extensionSender,
      extensionId,
      extensionPrefix,
      cancellationResponse
    )
    await pending

    expect(receivedSignal?.aborted).toBe(true)
    expect(cancellationResponse).toHaveBeenCalledWith({
      success: true,
      cancelled: true
    })
    expect(requestResponse.mock.calls[0][0]).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.Timeout, status: 408 }
    })
    expect(mocks.error).not.toHaveBeenCalled()
    expect(mocks.recordDiagnostic).not.toHaveBeenCalled()
  })
})
