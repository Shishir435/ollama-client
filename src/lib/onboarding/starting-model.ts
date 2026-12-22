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

/** Below this, answers are poor enough to spoil a first impression. */
const USEFUL_PARAMETERS = 3e9

/**
 * The model the one-click path starts with, in order: the user's previous
 * choice; one already in memory, which answers at once; the smallest of a
 * useful size, since that answers on most machines; the largest of the tiny
 * ones; the first listed. A size the provider does not report is never guessed.
 */
export const pickStartingModel = <T extends StartingModelCandidate>(
  models: readonly T[],
  previous?: SelectedModelRef | null,
  loadedNames: readonly string[] = []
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
  const loaded = models.find((model) => loadedNames.includes(model.name))
  if (loaded) return loaded
  const sized = models
    .flatMap((model) => {
      const count = parameterCount(model.details?.parameter_size)
      return count === undefined ? [] : [{ model, count }]
    })
    .sort((a, b) => a.count - b.count)
  const start =
    sized.find(({ count }) => count >= USEFUL_PARAMETERS) ?? sized.at(-1)
  return start?.model ?? models[0]
}
