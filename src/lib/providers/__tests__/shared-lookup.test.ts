import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSharedLookup } from "../shared-lookup"

/** A request answered by hand, that rejects when it is cancelled. */
const held = () => {
  let answer: (value: string) => void = () => {}
  const signals: AbortSignal[] = []
  const run = vi.fn((signal: AbortSignal) => {
    signals.push(signal)
    return new Promise<string>((resolve, reject) => {
      answer = resolve
      signal.addEventListener("abort", () => reject(signal.reason))
    })
  })
  return { run, signals, answer: (value: string) => answer(value) }
}

describe("createSharedLookup", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("shares one request and keeps its answer for a moment", async () => {
    const lookup = createSharedLookup<string>(1000)
    const { run, answer } = held()
    const both = Promise.all([lookup.get("a", run), lookup.get("a", run)])
    answer("details")
    expect(await both).toEqual(["details", "details"])
    expect(await lookup.get("a", run)).toBe("details")
    expect(run).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1000)
    void lookup.get("a", run)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("asks separately for different things", () => {
    const lookup = createSharedLookup<string>(1000)
    const { run } = held()
    void lookup.get("a", run)
    void lookup.get("b", run)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("lets one caller leave without cancelling the others", async () => {
    const lookup = createSharedLookup<string>(1000)
    const { run, signals, answer } = held()
    const leaving = new AbortController()
    const left = lookup.get("a", run, leaving.signal)
    const stays = lookup.get("a", run)
    leaving.abort(new Error("left"))
    await expect(left).rejects.toThrow("left")
    expect(signals[0].aborted).toBe(false)
    answer("details")
    expect(await stays).toBe("details")
  })

  it("cancels a request nobody waits for, and starts again for the next", async () => {
    const lookup = createSharedLookup<string>(1000)
    const { run, signals, answer } = held()
    const leaving = new AbortController()
    const left = lookup.get("a", run, leaving.signal)
    leaving.abort(new Error("left"))
    await expect(left).rejects.toThrow("left")
    expect(signals[0].aborted).toBe(true)

    const next = lookup.get("a", run)
    answer("details")
    expect(await next).toBe("details")
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("does not keep a failure", async () => {
    const lookup = createSharedLookup<string>(1000)
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce("details")
    await expect(lookup.get("a", run)).rejects.toThrow("down")
    expect(await lookup.get("a", run)).toBe("details")
  })
})
