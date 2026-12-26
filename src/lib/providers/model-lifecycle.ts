import type { LoadedModel } from "@ollama-client/contracts/model-rpc"
import { createAppError } from "@/lib/error-utils"

export const lifecycleRequestFailed = (
  operation: string,
  response: Response,
  providerId: string
) =>
  createAppError(`${operation} failed with ${response.status}`, {
    kind: "provider",
    status: response.status,
    userMessage:
      response.statusText || `The provider rejected the ${operation} request`,
    providerId,
    retryable: response.status >= 500
  })

interface OllamaPsModel {
  name?: string
  model?: string
  size?: number
  details?: {
    family?: string
    parameter_size?: string
    quantization_level?: string
  }
}

export const normalizeOllamaLoadedModel = (
  model: OllamaPsModel
): LoadedModel => ({
  name: model.name ?? model.model ?? "",
  sizeBytes: model.size ?? 0,
  family: model.details?.family ?? "",
  parameterSize: model.details?.parameter_size ?? "",
  quantizationLevel: model.details?.quantization_level ?? ""
})

interface LmStudioModel {
  architecture?: string | null
  quantization?: { name?: string | null } | null
  size_bytes?: number
  params_string?: string | null
  loaded_instances?: Array<{ id?: string }>
}

/** LM Studio lists every model it has; the loaded ones carry instances. */
export const normalizeLmStudioLoadedModels = (
  model: LmStudioModel
): LoadedModel[] =>
  (model.loaded_instances ?? []).flatMap(({ id }) =>
    id
      ? [
          {
            name: id,
            sizeBytes: model.size_bytes ?? 0,
            family: model.architecture ?? "",
            parameterSize: model.params_string ?? "",
            quantizationLevel: model.quantization?.name ?? ""
          }
        ]
      : []
  )

export const lmStudioApiRoot = (baseUrl: string): string =>
  baseUrl.replace(/\/v1\/?$/, "")
