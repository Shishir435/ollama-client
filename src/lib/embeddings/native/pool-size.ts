const MAX_WORKERS = 4
/** Each busy copy of the model takes about 300 MB, so a small machine keeps one. */
const SMALL_MACHINE_GB = 4

/** Workers the bundled model may use here. Half the cores always stay free. */
export const bundledPoolSize = (): number => {
  const { hardwareConcurrency, deviceMemory } = navigator as Navigator & {
    /** Chromium only. */
    deviceMemory?: number
  }
  if (deviceMemory !== undefined && deviceMemory <= SMALL_MACHINE_GB) return 1
  const spare = Math.floor((hardwareConcurrency || 1) / 2)
  return Math.min(MAX_WORKERS, Math.max(1, spare))
}

/**
 * Texts to send at once: one in each worker and one ready behind it. A single
 * worker gets one at a time, so no text spends its timeout waiting in line.
 */
export const bundledConcurrency = (): number => {
  const size = bundledPoolSize()
  return size === 1 ? 1 : size * 2
}
