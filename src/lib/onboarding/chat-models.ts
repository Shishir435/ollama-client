import { isLikelyEmbeddingModelName } from "@/lib/embeddings/model-name-filter"

interface ModelListEntry {
  name: string
  capabilityHints?: { modelType?: string | null } | null
}

/**
 * Whether a catalog entry can be chatted with. A model the catalog types as an
 * embedding model, or whose name reads as one, cannot answer a prompt.
 */
export const isChatModel = (model: ModelListEntry): boolean =>
  model.capabilityHints?.modelType?.toLowerCase() !== "embedding" &&
  !isLikelyEmbeddingModelName(model.name)

/** The entries of a catalog the user can pick as a chat model. */
export const chatModelsOnly = <T extends ModelListEntry>(
  models: readonly T[]
): T[] => models.filter(isChatModel)
