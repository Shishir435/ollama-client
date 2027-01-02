import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/worker-heartbeat", () => ({ keepWorkerAwake: () => () => {} }))

const load = async () => {
  vi.resetModules()
  return import("../turn-execution")
}

describe("holding turns while a backup is restored", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("stops the running turn, waits for it, then holds writes and new turns", async () => {
    const turns = await load()
    const release = turns.claimTurnExecution("a")
    const stop = vi.fn(async () => {})
    let paused = false
    const pausing = turns.pauseTurns(stop).then(() => {
      paused = true
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(stop).toHaveBeenCalledOnce()
    expect(paused).toBe(false)
    /** The stopped turn may still record what it had. */
    expect(turns.turnWritesHeld()).toBe(false)
    release?.()
    await pausing
    expect(turns.turnWritesHeld()).toBe(true)

    let started = false
    void turns.turnsAllowed()?.then(() => {
      started = true
    })
    await vi.advanceTimersByTimeAsync(10)
    expect(started).toBe(false)
    turns.resumeTurns(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toBe(true)
    expect(turns.turnWritesHeld()).toBe(false)
    expect(turns.turnsAllowed()).toBeUndefined()
  })

  it("goes on without a turn that ignores its stop, and never lets it write", async () => {
    const turns = await load()
    const release = turns.claimTurnExecution("stuck")
    const pausing = turns.pauseTurns(async () => {})
    await vi.advanceTimersByTimeAsync(5000)
    await pausing
    turns.resumeTurns(true)
    expect(turns.turnWritesHeld()).toBe(true)
    release?.()
    expect(turns.turnWritesHeld()).toBe(false)
  })

  it("marks a new set of rows only when the restore replaced them", async () => {
    const turns = await load()
    const before = turns.rowGeneration()
    await turns.pauseTurns(async () => {})
    turns.resumeTurns(false)
    expect(turns.rowGeneration()).toBe(before)
    await turns.pauseTurns(async () => {})
    turns.resumeTurns(true)
    expect(turns.rowGeneration()).not.toBe(before)
  })
})
