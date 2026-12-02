import browser from "@/lib/browser-api"
import { logger } from "@/lib/logger"

const SYNC_QUOTA_BYTES = 102_400
const SYNC_QUOTA_BYTES_PER_ITEM = 8_192

const encoder = new TextEncoder()
const bytes = (value: string): number => encoder.encode(value).length

/** Once per session: this fires on a write path, and it is a property of the
 * browser, not of the value being written. */
let warnedTotalCheckUnavailable = false

const warnTotalCheckUnavailable = (error: unknown): void => {
  if (warnedTotalCheckUnavailable) return
  warnedTotalCheckUnavailable = true
  logger.warn(
    "Sync total-quota check unavailable; per-item limit still enforced",
    "SyncQuota",
    { error }
  )
}

export class SyncStorageQuotaError extends Error {
  constructor(
    readonly key: string,
    readonly kind: "item" | "total",
    readonly predictedBytes: number,
    readonly limitBytes: number
  ) {
    super(
      `Sync storage ${kind} quota exceeded for ${key}: ${predictedBytes} > ${limitBytes} bytes`
    )
    this.name = "SyncStorageQuotaError"
  }
}

const isFirefoxStorage = () =>
  /Firefox\//i.test(globalThis.navigator?.userAgent ?? "")

const syncItemBytes = (key: string, serialized: string): number => {
  // Chromium's JSON writer also escapes these three characters. Both
  // browsers count the UTF-8 key itself and the serialized value.
  const valueBytes = isFirefoxStorage()
    ? bytes(serialized)
    : bytes(serialized) +
      5 * (serialized.match(/</g)?.length ?? 0) +
      3 * (serialized.match(/[\u2028\u2029]/g)?.length ?? 0)
  return bytes(key) + valueBytes
}

export const exceedsSyncItemLimit = (
  key: string,
  nativeValue: unknown
): boolean => {
  const serialized = JSON.stringify(nativeValue)
  return (
    serialized !== undefined &&
    syncItemBytes(key, serialized) > SYNC_QUOTA_BYTES_PER_ITEM
  )
}

/** The same keys and values the caller will send to browser.storage.sync.set. */
export const assertSyncStorageQuota = async (
  items: Record<string, unknown>,
  { removing = [] }: { removing?: readonly string[] } = {}
): Promise<void> => {
  const keys: string[] = []
  let incomingBytes = 0
  for (const [key, value] of Object.entries(items)) {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) continue
    const itemBytes = syncItemBytes(key, serialized)
    if (itemBytes > SYNC_QUOTA_BYTES_PER_ITEM) {
      throw new SyncStorageQuotaError(
        key,
        "item",
        itemBytes,
        SYNC_QUOTA_BYTES_PER_ITEM
      )
    }
    keys.push(key)
    incomingBytes += itemBytes
  }
  if (keys.length === 0) return

  const key = keys.length === 1 ? keys[0] : "batch"
  if (incomingBytes > SYNC_QUOTA_BYTES) {
    throw new SyncStorageQuotaError(
      key,
      "total",
      incomingBytes,
      SYNC_QUOTA_BYTES
    )
  }

  // A batch replaces all of these keys in one write. Credit their current bytes
  // once, including keys the journaled backup transaction removes before set.
  const replaced = [...new Set([...keys, ...removing])]
  const sync = browser.storage?.sync
  let predicted: number
  try {
    if (isFirefoxStorage() && sync) {
      // Firefox enforces the full JSON map size. Its getBytesInUse reports the
      // per-item sum and omits the JSON map overhead.
      const remaining = await sync.get(null)
      for (const replacedKey of replaced) delete remaining[replacedKey]
      predicted = bytes(JSON.stringify({ ...remaining, ...items }))
    } else {
      if (typeof sync?.getBytesInUse !== "function") return
      const [total, current] = await Promise.all([
        sync.getBytesInUse(null),
        sync.getBytesInUse(replaced.length === 1 ? replaced[0] : replaced)
      ])
      predicted = Math.max(0, total - current) + incomingBytes
    }
  } catch (error) {
    // The browser still enforces its quota if usage information is unavailable.
    warnTotalCheckUnavailable(error)
    return
  }

  if (predicted > SYNC_QUOTA_BYTES) {
    throw new SyncStorageQuotaError(key, "total", predicted, SYNC_QUOTA_BYTES)
  }
}
