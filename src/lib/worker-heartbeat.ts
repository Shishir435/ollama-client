import { browser } from "@/lib/browser-api"

/**
 * Chromium ends a worker after 30s without extension activity. An open port and
 * a provider fetch are not such activity, so a model that is slow to its first
 * token outlives the worker waiting on it. Any extension API call counts.
 */
const HEARTBEAT_MS = 20_000

let holders = 0
let heartbeat: ReturnType<typeof setInterval> | undefined

/** Keep the worker alive until the returned release is called. */
export const keepWorkerAwake = (): (() => void) => {
  holders += 1
  heartbeat ??= setInterval(() => {
    void browser.runtime.getPlatformInfo?.().catch(() => undefined)
  }, HEARTBEAT_MS)
  let released = false
  return () => {
    if (released) return
    released = true
    holders -= 1
    if (holders > 0) return
    clearInterval(heartbeat)
    heartbeat = undefined
  }
}
