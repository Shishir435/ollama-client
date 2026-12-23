import { describe, expect, it } from "vitest"
import { createLimiter } from "../limiter"

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const flush = () => new Promise((resolve) => setTimeout(resolve))

describe("createLimiter", () => {
  it("runs a bounded number at once, in order, through failures", async () => {
    const limit = createLimiter(() => 2)
    const started: number[] = []
    const gates = Array.from({ length: 4 }, deferred)
    const results = gates.map((gate, index) =>
      limit(async () => {
        started.push(index)
        await gate.promise
        if (index === 0) throw new Error("failed")
        return index
      }).catch((error: Error) => error.message)
    )
    await flush()
    expect(started).toEqual([0, 1])
    gates[0].resolve()
    await flush()
    expect(started).toEqual([0, 1, 2])
    for (const gate of gates) gate.resolve()
    expect(await Promise.all(results)).toEqual(["failed", 1, 2, 3])
  })

  it("drops an aborted task from the line without using its slot", async () => {
    const limit = createLimiter(() => 1)
    const gate = deferred()
    const controller = new AbortController()
    const first = limit(() => gate.promise)
    const second = limit(async () => "ran", controller.signal)
    const third = limit(async () => "third")
    controller.abort()
    await expect(second).rejects.toMatchObject({ name: "AbortError" })
    gate.resolve()
    await first
    expect(await third).toBe("third")
  })
})
