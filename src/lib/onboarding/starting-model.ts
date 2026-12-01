import type { SelectedModelRef } from "@/types/model"

interface StartingModelCandidate {
  name: string
  providerId?: string
  details?: { parameter_size?: string | null } | null
}

const SIZE_UNITS: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }

/** Parameter count from a reported size such as "8B" or "999.9M"; undefined when absent or unreadable. */
const parameterCount = (raw: string | null | undefined): number | undefined => {
  const match = /^(\d+(?:\.\d+)?)\s*([KMBT])?$/i.exec(raw?.trim() ?? "")
  if (!match) return undefined
  const count =
    Number(match[1]) * (SIZE_UNITS[match[2]?.toUpperCase() ?? ""] ?? 1)
  return Number.isFinite(count) && count > 0 ? count : undefined
}

/**
 * The model the one-click path starts with. The user's previous choice wins
 * when it is still listed; otherwise the smallest model whose size the
 * provider reports, since a small model answers on any machine; otherwise the
 * first listed. A size the provider does not report is never guessed.
 */
export const pickStartingModel = <T extends StartingModelCandidate>(
  models: readonly T[],
  previous?: SelectedModelRef | null
): T | undefined => {
  if (models.length === 0) return undefined
  const preferred = previous
    ? models.find(
        (model) =>
          model.name === previous.modelId &&
          (!model.providerId || model.providerId === previous.providerId)
      )
    : undefined
  if (preferred) return preferred
  let smallest: { model: T; count: number } | undefined
  for (const model of models) {
    const count = parameterCount(model.details?.parameter_size)
    if (count !== undefined && (!smallest || count < smallest.count)) {
      smallest = { model, count }
    }
  }
  return smallest?.model ?? models[0]
}
