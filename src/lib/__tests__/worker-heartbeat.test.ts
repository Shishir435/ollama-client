import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const getPlatformInfo = vi.hoisted(() => vi.fn())
vi.mock("@/lib/browser-api", () => ({
  browser: { runtime: { getPlatformInfo } }
}))

import { keepWorkerAwake } from "../worker-heartbeat"

/** Chromium ends an idle worker after this long. */
const WORKER_IDLE_LIMIT_MS = 30_000

describe("keepWorkerAwake", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    getPlatformInfo.mockReset().mockResolvedValue({ os: "mac" })
  })
  afterEach(() => vi.useRealTimers())

  it("calls the browser inside every idle window until released", () => {
    const release = keepWorkerAwake()
    for (let window = 1; window <= 5; window += 1) {
      getPlatformInfo.mockClear()
      vi.advanceTimersByTime(WORKER_IDLE_LIMIT_MS)
      expect(getPlatformInfo).toHaveBeenCalled()
    }
    release()
    getPlatformInfo.mockClear()
    vi.advanceTimersByTime(WORKER_IDLE_LIMIT_MS * 4)
    expect(getPlatformInfo).not.toHaveBeenCalled()
  })

  it("stays awake until the last holder lets go, counting each once", () => {
    const first = keepWorkerAwake()
    const second = keepWorkerAwake()
    first()
    first()
    vi.advanceTimersByTime(WORKER_IDLE_LIMIT_MS)
    expect(getPlatformInfo).toHaveBeenCalled()
    second()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("starts again after it stopped", () => {
    keepWorkerAwake()()
    const release = keepWorkerAwake()
    vi.advanceTimersByTime(WORKER_IDLE_LIMIT_MS)
    expect(getPlatformInfo).toHaveBeenCalled()
    release()
  })
})
