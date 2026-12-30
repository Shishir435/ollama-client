/** One worker reads a long page in about 25 seconds, two in about 12. */
const MIN_WORKERS = 2
const MAX_WORKERS = 4
/** What a user can pick in Settings. 0 lets the extension decide. */
export const BUNDLED_WORKER_CHOICES = [0, 2, 3, 4] as const
export type BundledWorkers = (typeof BUNDLED_WORKER_CHOICES)[number]

/**
 * The offscreen document that runs the model cannot read settings, so each
 * request carries the choice and whoever starts or paces workers records it.
 */
let chosen: BundledWorkers = 0
export const chooseBundledWorkers = (workers: BundledWorkers): void => {
  chosen = workers
}

/**
 * Threads for one worker, or 1 where the page may not share memory with them:
 * Firefox, and any computer with too few cores to gain from it. They share one
 * copy of the model, so its size sets no limit here.
 */
export const bundledThreads = (): number => {
  if (!globalThis.crossOriginIsolated) return 1
  const spare = Math.floor((navigator.hardwareConcurrency || 1) / 2)
  return chosen || Math.min(MAX_WORKERS, Math.max(1, spare))
}

/**
 * Workers the bundled model may use here. Each busy copy takes about 300 MB,
 * often beside a chat model, so four need 16 GB and half the cores spare. Older
 * Chrome never reports more than 8 GB and Firefox reports nothing; both get two
 * unless the user picks more.
 */
export const bundledPoolSize = (): number => {
  if (chosen) return chosen
  const { hardwareConcurrency, deviceMemory } = navigator as Navigator & {
    /** Chromium only. */
    deviceMemory?: number
  }
  if ((deviceMemory ?? 0) < 16) return MIN_WORKERS
  const spare = Math.floor((hardwareConcurrency || 1) / 2)
  return Math.min(MAX_WORKERS, Math.max(MIN_WORKERS, spare))
}

/** Texts to send at once: one in each worker and one ready behind it. */
export const bundledConcurrency = (): number => bundledPoolSize() * 2
