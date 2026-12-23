/**
 * Runs at most `max()` tasks at a time, in the order they were asked for. An
 * aborted signal takes a task out of the line at once.
 */
export const createLimiter = (max: () => number) => {
  let active = 0
  const waiting: (() => void)[] = []

  const enter = (signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted()
    if (active < max()) {
      active++
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const admit = () => {
        signal?.removeEventListener("abort", leave)
        resolve()
      }
      const leave = () => {
        waiting.splice(waiting.indexOf(admit), 1)
        reject(signal?.reason)
      }
      waiting.push(admit)
      signal?.addEventListener("abort", leave, { once: true })
    })
  }

  return async <T>(
    task: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> => {
    await enter(signal)
    try {
      return await task()
    } finally {
      /** The next in line takes over this slot, so `active` stays as it is. */
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}
