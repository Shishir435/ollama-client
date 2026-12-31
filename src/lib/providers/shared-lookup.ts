interface Lookup<T> {
  result: Promise<T>
  controller: AbortController
  waiting: number
  /** Unset while the request runs. */
  expiresAt?: number
}

const LIMIT = 50

/**
 * Callers asking for the same thing at the same time share one request, and
 * its answer is reused for `keepForMs`. A failure is never kept.
 *
 * Each caller can stop waiting on its own; the request itself is cancelled
 * only once nobody is left waiting for it.
 */
export const createSharedLookup = <T>(keepForMs: number) => {
  const lookups = new Map<string, Lookup<T>>()

  const start = (
    key: string,
    run: (signal: AbortSignal) => Promise<T>
  ): Lookup<T> => {
    const controller = new AbortController()
    const lookup: Lookup<T> = {
      controller,
      waiting: 0,
      result: run(controller.signal)
    }
    const forget = () => {
      if (lookups.get(key) === lookup) lookups.delete(key)
    }
    lookup.result.then(() => {
      lookup.expiresAt = Date.now() + keepForMs
    }, forget)
    controller.signal.addEventListener("abort", forget)
    lookups.delete(key)
    lookups.set(key, lookup)
    const oldest = lookups.keys().next()
    if (lookups.size > LIMIT && !oldest.done) lookups.delete(oldest.value)
    return lookup
  }

  const get = async (
    key: string,
    run: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> => {
    signal?.throwIfAborted()
    const known = lookups.get(key)
    const lookup =
      known && (known.expiresAt === undefined || known.expiresAt > Date.now())
        ? known
        : start(key, run)
    lookup.waiting += 1
    let stopWaiting = () => {}
    try {
      if (!signal) return await lookup.result
      const stopped = new Promise<never>((_, reject) => {
        const onAbort = () => reject(signal.reason)
        signal.addEventListener("abort", onAbort, { once: true })
        stopWaiting = () => signal.removeEventListener("abort", onAbort)
      })
      return await Promise.race([lookup.result, stopped])
    } finally {
      stopWaiting()
      lookup.waiting -= 1
      if (lookup.waiting === 0 && lookup.expiresAt === undefined)
        lookup.controller.abort()
    }
  }

  return { get, clear: () => lookups.clear() }
}
