import type {
  ModelPullJobResult,
  ModelPullSubmitRequest
} from "@ollama-client/contracts/model-pull-rpc"
import { createAbortTimeout } from "@ollama-client/runtime-core/cancellation"
import { writeCheckpoint } from "@ollama-client/runtime-core/checkpoint"
import { consumePullStream } from "@/background/handlers/handle-pull-stream"
import { PULL_CONNECT_TIMEOUT_MS } from "@/background/lib/fetch-timeout"
import { createAppError, isAbortError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { resolveProviderBaseUrl } from "@/lib/providers/base-url"
import { ProviderFactory } from "@/lib/providers/factory"
import { ProviderId } from "@/lib/providers/types"
import {
  findActiveModelPullRun,
  getModelPullRun,
  listActiveModelPullRuns,
  type ModelPullRun,
  saveModelPullRun
} from "@/lib/repositories/model-pull-runs"
import { toAppFailure } from "@/protocol/app-failure"
import { MODEL_PULL_EVENT_TYPES } from "@/protocol/streams"
import type { DefaultProviderPullRequest } from "@/types"

interface ActivePull {
  controller: AbortController
  promise: Promise<void>
}

const activePulls = new Map<string, ActivePull>()

const forwardAbort = (
  signal: AbortSignal | undefined,
  controller: AbortController
): (() => void) => {
  if (!signal) return () => undefined
  const abort = () => controller.abort(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener("abort", abort, { once: true })
  return () => signal.removeEventListener("abort", abort)
}

const resultFromRun = (run: ModelPullRun): ModelPullJobResult => ({
  jobId: run.id,
  model: run.model,
  ...(run.providerId && { providerId: run.providerId }),
  status: run.status,
  ...(run.statusText && { statusText: run.statusText }),
  ...(run.progress !== undefined && { progress: run.progress }),
  ...(run.failure && { failure: run.failure })
})

const checkpoint = async (
  run: ModelPullRun,
  patch: Partial<ModelPullRun>,
  options: { flush?: boolean } = {}
): Promise<ModelPullRun> =>
  writeCheckpoint(run, patch, (updated) => saveModelPullRun(updated, options))

const buildPullRequest = (
  baseUrl: string,
  providerId: string,
  model: string,
  apiKey: string | undefined
): {
  endpoint: string
  headers: Record<string, string>
  body: string
  isLmStudio: boolean
} => {
  const isLmStudio = providerId === ProviderId.LM_STUDIO
  const endpoint = isLmStudio
    ? `${baseUrl.replace(/\/v1\/?$/, "")}/api/v1/models/download`
    : `${baseUrl}/api/pull`
  const requestBody: DefaultProviderPullRequest = { name: model }
  return {
    endpoint,
    headers: {
      "Content-Type": "application/json",
      ...(isLmStudio && apiKey?.trim()
        ? { Authorization: `Bearer ${apiKey.trim()}` }
        : {})
    },
    body: JSON.stringify(isLmStudio ? { model } : requestBody),
    isLmStudio
  }
}

const throwForFailedResponse = (
  response: Response,
  providerId: string,
  model: string,
  baseUrl: string
): void => {
  if (response.ok) return
  throw createAppError(response.statusText || "Model download request failed", {
    kind: "provider",
    status: response.status,
    providerId,
    model,
    baseUrl,
    retryable: response.status >= 500
  })
}

const consumeDurablePullStream = async (
  response: Response,
  run: ModelPullRun,
  controller: AbortController,
  providerId: string
): Promise<ModelPullRun> => {
  if (!response.body) {
    throw createAppError("No response body received", {
      kind: "provider",
      providerId,
      model: run.model
    })
  }

  let current = run
  let terminal = false
  await consumePullStream(response, {
    isCancelled: () => controller.signal.aborted,
    onEvent: async (event) => {
      if (event.type === MODEL_PULL_EVENT_TYPES.PROGRESS) {
        current = await checkpoint(
          current,
          {
            status: "running",
            statusText: event.status,
            ...(event.progress !== undefined && { progress: event.progress })
          },
          { flush: false }
        )
        return
      }

      terminal = true
      current =
        event.type === MODEL_PULL_EVENT_TYPES.COMPLETE
          ? await checkpoint(current, {
              status: "completed",
              statusText: event.status || "Success",
              progress: 100
            })
          : await checkpoint(current, {
              status: "failed",
              statusText: event.failure.message,
              failure: event.failure
            })
    }
  })
  controller.signal.throwIfAborted()
  if (!terminal) {
    throw createAppError("Model download stream ended before completion", {
      kind: "network",
      providerId,
      model: current.model,
      retryable: true
    })
  }
  return current
}

const persistExecutionFailure = async (
  run: ModelPullRun,
  error: unknown,
  recoverySignal: AbortSignal | undefined,
  timedOut: boolean
): Promise<void> => {
  if (run.status === "completed" || run.status === "failed") return
  if (recoverySignal?.aborted) return

  const cancelled = isAbortError(error) && !timedOut
  const failure = cancelled
    ? undefined
    : toAppFailure(error, {
        status: timedOut ? 408 : undefined,
        fallbackMessage: timedOut
          ? `Connection timed out after ${PULL_CONNECT_TIMEOUT_MS / 1000}s`
          : "Failed to pull model",
        providerId: run.providerId
      })
  await checkpoint(run, {
    status: cancelled ? "cancelled" : "failed",
    statusText: cancelled ? "Cancelled" : failure?.message,
    failure
  })
}

const execute = async (
  initialRun: ModelPullRun,
  controller: AbortController,
  recoverySignal?: AbortSignal
): Promise<void> => {
  let run = initialRun
  const connectTimeout = createAbortTimeout(controller, PULL_CONNECT_TIMEOUT_MS)
  try {
    run = await checkpoint(run, {
      status: "running",
      statusText: "Connecting..."
    })
    const provider = await ProviderFactory.getProviderForModel(
      run.model,
      run.providerId
    )
    if (!provider.capabilities.modelPull) {
      throw createAppError("Model download is not supported by this provider", {
        kind: "validation",
        status: 400,
        providerId: provider.id,
        model: run.model
      })
    }

    const baseUrl = resolveProviderBaseUrl(provider.config)
    const pull = buildPullRequest(
      baseUrl,
      provider.id,
      run.model,
      provider.config.apiKey
    )
    const response = await fetch(pull.endpoint, {
      method: "POST",
      headers: pull.headers,
      body: pull.body,
      signal: controller.signal
    })
    connectTimeout.clear()
    throwForFailedResponse(response, provider.id, run.model, baseUrl)

    if (pull.isLmStudio) {
      await checkpoint(run, {
        status: "completed",
        statusText: "Download requested",
        progress: 100
      })
      return
    }
    run = await consumeDurablePullStream(response, run, controller, provider.id)
  } catch (error) {
    connectTimeout.clear()
    await persistExecutionFailure(
      run,
      error,
      recoverySignal,
      connectTimeout.timedOut()
    )
  }
}

const start = (
  run: ModelPullRun,
  recoverySignal?: AbortSignal
): Promise<void> => {
  const active = activePulls.get(run.id)
  if (active) return active.promise
  const controller = new AbortController()
  const stopForwarding = forwardAbort(recoverySignal, controller)
  const promise = execute(run, controller, recoverySignal).finally(() => {
    stopForwarding()
    activePulls.delete(run.id)
  })
  activePulls.set(run.id, { controller, promise })
  return promise
}

export const ModelPullService = {
  async submit(request: ModelPullSubmitRequest): Promise<ModelPullJobResult> {
    const existing = await findActiveModelPullRun(
      request.model,
      request.providerId
    )
    if (existing) {
      void start(existing)
      return resultFromRun(existing)
    }

    const now = Date.now()
    const run: ModelPullRun = {
      id: crypto.randomUUID(),
      model: request.model,
      providerId: request.providerId,
      status: "queued",
      statusText: "Starting...",
      createdAt: now,
      updatedAt: now
    }
    await saveModelPullRun(run)
    void start(run).catch((error) => {
      logger.error("Durable model pull failed", "ModelPullService", {
        jobId: run.id,
        error
      })
    })
    return resultFromRun(run)
  },

  async get(jobId: string): Promise<ModelPullJobResult> {
    const run = await getModelPullRun(jobId)
    if (!run) {
      throw createAppError("Model download job not found", {
        kind: "validation",
        status: 404
      })
    }
    return resultFromRun(run)
  },

  async listActive(): Promise<ModelPullJobResult[]> {
    const runs = await listActiveModelPullRuns()
    return runs.map(resultFromRun)
  },

  async cancel(jobId: string): Promise<ModelPullJobResult> {
    const active = activePulls.get(jobId)
    active?.controller.abort()
    await active?.promise

    const run = await getModelPullRun(jobId)
    if (!run) {
      throw createAppError("Model download job not found", {
        kind: "validation",
        status: 404
      })
    }
    if (run.status === "queued" || run.status === "running") {
      const cancelled = await checkpoint(run, {
        status: "cancelled",
        statusText: "Cancelled"
      })
      return resultFromRun(cancelled)
    }
    return resultFromRun(run)
  },

  async resumeIncomplete(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const runs = await listActiveModelPullRuns()
    signal?.throwIfAborted()
    await Promise.all(runs.map((run) => start(run, signal)))
    signal?.throwIfAborted()
  }
}
