/**
 * Each busy copy of the model takes about 300 MB, often beside a chat model that
 * needs the rest of the memory. Older Chrome never reports more than 8 GB and
 * Firefox reports nothing, so both count as 8 GB.
 */
const maxWorkers = (memoryGb = 8): number =>
  memoryGb >= 16 ? 4 : memoryGb > 4 ? 2 : 1

/** Workers the bundled model may use here. Half the cores always stay free. */
export const bundledPoolSize = (): number => {
  const { hardwareConcurrency, deviceMemory } = navigator as Navigator & {
    /** Chromium only. */
    deviceMemory?: number
  }
  const spare = Math.floor((hardwareConcurrency || 1) / 2)
  return Math.min(maxWorkers(deviceMemory), Math.max(1, spare))
}

/**
 * Texts to send at once: one in each worker and one ready behind it. A single
 * worker gets one at a time, so no text spends its timeout waiting in line.
 */
export const bundledConcurrency = (): number => {
  const size = bundledPoolSize()
  return size === 1 ? 1 : size * 2
}
