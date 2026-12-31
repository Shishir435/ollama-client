import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` }
  }
}))

type Request = { id: string; text?: string; query?: string; cancel?: true }

/** Answers a cancel like the real worker does; vectors are sent by the test. */
class FakeWorker {
  static all: FakeWorker[] = []
  static addresses: string[] = []
  onmessage?: (event: { data: unknown }) => void
  onerror?: () => void
  current?: Request
  texts: string[] = []
  postMessage = vi.fn((message: Request) => {
    if (message.cancel) queueMicrotask(() => this.fail())
    else {
      this.current = message
      this.texts.push(message.text ?? "")
    }
  })
  terminate = vi.fn()
  constructor(url: string) {
    FakeWorker.addresses.push(String(url))
    FakeWorker.all.push(this)
  }
  answer() {
    const id = this.current?.id
    this.onmessage?.({ data: { id, vector: Array(384).fill(0.5) } })
  }
  rate(score: number) {
    this.onmessage?.({ data: { id: this.current?.id, score } })
  }
  fail() {
    this.onmessage?.({ data: { id: this.current?.id, error: "failed" } })
  }
}
const running = () =>
  FakeWorker.all.filter((worker) => !worker.terminate.mock.calls.length)
const flush = () => vi.advanceTimersByTimeAsync(0)

const machine = (hardwareConcurrency: number, deviceMemory?: number) =>
  vi.stubGlobal("navigator", { hardwareConcurrency, deviceMemory })

/** Loads the module fresh, and records the order in which texts finish. */
const load = async () => {
  const { generateInNativeWorker } = await import("../worker-client")
  const finished: string[] = []
  const failed: Record<string, Error> = {}
  const send = (
    text: string,
    options?: Parameters<typeof generateInNativeWorker>[1]
  ) =>
    void generateInNativeWorker(text, options).then(
      () => finished.push(text),
      (error: Error) => {
        failed[text] = error
      }
    )
  return { generateInNativeWorker, send, finished, failed }
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  FakeWorker.all = []
  vi.stubGlobal("Worker", FakeWorker)
  machine(8, 16)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("native worker cancellation", () => {
  it("reports an inference timeout as such, and replaces only the stuck worker", async () => {
    const { send, failed, finished } = await load()
    send("stuck")
    await vi.advanceTimersByTimeAsync(59_999)
    expect(failed.stuck).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(failed.stuck).toMatchObject({ name: "TimeoutError" })
    expect(FakeWorker.all[0].terminate).toHaveBeenCalledOnce()
    send("next")
    running()[0].answer()
    await flush()
    expect(finished).toEqual(["next"])
  })
  it("preserves explicit user cancellation", async () => {
    const { send, failed } = await load()
    const controller = new AbortController()
    send("running", { signal: controller.signal })
    send("waiting", { signal: controller.signal })
    controller.abort()
    await flush()
    expect(failed.running).toMatchObject({ name: "AbortError" })
    expect(failed.waiting).toMatchObject({ name: "AbortError" })
    const [worker] = FakeWorker.all
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      id: expect.any(String),
      cancel: true
    })
    expect(worker.texts).toEqual(["running"])
  })
  it("replaces a worker that never answers a cancel", async () => {
    const { send, finished } = await load()
    const controller = new AbortController()
    send("hung", { signal: controller.signal })
    const [hung] = FakeWorker.all
    hung.fail = () => undefined
    controller.abort()
    send("next")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(hung.terminate).toHaveBeenCalledOnce()
    running()[0].answer()
    await flush()
    expect(finished).toEqual(["next"])
  })
  it("frees the model soon after the last text, but not between texts", async () => {
    const { generateInNativeWorker } = await load()
    const cancelled = async () => {
      const controller = new AbortController()
      const result = generateInNativeWorker("hello", {
        signal: controller.signal
      })
      controller.abort()
      await expect(result).rejects.toThrow()
    }
    await cancelled()
    await vi.advanceTimersByTimeAsync(20_000)
    await cancelled()
    const [worker] = FakeWorker.all
    await vi.advanceTimersByTimeAsync(20_000)
    expect(worker.terminate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
})

describe("native worker pool", () => {
  it.each([
    ["two cores", 2, 8, 2],
    ["little memory", 12, 4, 2],
    ["two cores and plenty of memory", 2, 16, 2],
    ["four cores", 4, 8, 2],
    ["plenty of both", 32, 16, 4],
    ["8 GB", 32, 8, 2],
    ["unknown memory", 8, undefined, 2]
  ])("sizes itself for %s", async (_name, cores, memory, size) => {
    machine(cores, memory)
    const { bundledPoolSize } = await import("../pool-size")
    expect(bundledPoolSize()).toBe(size)
    const { send } = await load()
    for (let i = 0; i < 20; i++) send(`${i}`, { background: true })
    expect(FakeWorker.all).toHaveLength(size)
  })
  it("uses the number the user picked, and more as soon as it is raised", async () => {
    machine(12, 8)
    const { send } = await load()
    const { chooseBundledWorkers } = await import("../pool-size")
    for (let i = 0; i < 10; i++) send(`${i}`, { background: true })
    expect(FakeWorker.all).toHaveLength(2)
    chooseBundledWorkers(4)
    send("next", { background: true })
    expect(FakeWorker.all).toHaveLength(4)
  })
  it("drops the extra copies once the user picks fewer", async () => {
    const { send, finished } = await load()
    const { chooseBundledWorkers } = await import("../pool-size")
    chooseBundledWorkers(4)
    for (let i = 0; i < 12; i++) send(`${i}`, { background: true })
    expect(running()).toHaveLength(4)
    chooseBundledWorkers(2)
    send("next", { background: true })
    /** Nobody loses the text they are working on. */
    expect(running()).toHaveLength(4)
    for (let i = 0; i < 10; i++) {
      for (const worker of running()) worker.answer()
      await flush()
      expect(running()).toHaveLength(2)
    }
    expect(finished).toHaveLength(13)
  })
  it("loads one copy for a question that meets one passage", async () => {
    const { send } = await load()
    send("passage", { background: true })
    send("question")
    expect(FakeWorker.all).toHaveLength(1)
  })
  it("reaches its full size on what one file sends at a time", async () => {
    const { bundledConcurrency } = await import("../pool-size")
    const { send } = await load()
    for (let i = 0; i < bundledConcurrency(); i++)
      send(`${i}`, { background: true })
    expect(FakeWorker.all).toHaveLength(4)
  })
  it("answers a question before the passages already waiting", async () => {
    machine(2)
    const { send, finished } = await load()
    for (const text of ["p1", "p2", "p3"]) send(text, { background: true })
    send("question")
    /** The second worker stays busy with p2 throughout. */
    for (let i = 0; i < 3; i++) {
      FakeWorker.all[0].answer()
      await flush()
    }
    expect(finished).toEqual(["p1", "question", "p3"])
  })
  it("does not leave a passage waiting forever behind steady questions", async () => {
    machine(2)
    const { send } = await load()
    send("q0")
    send("passage", { background: true })
    for (let i = 1; i < 10; i++) {
      send(`q${i}`)
      await vi.advanceTimersByTimeAsync(4_000)
      FakeWorker.all[0].answer()
    }
    expect(FakeWorker.all[0].texts).toContain("passage")
  })
  it("keeps room for a question when indexing has filled its own", async () => {
    const { send, failed } = await load()
    for (let i = 0; i < 33; i++) send(`${i}`, { background: true })
    send("question")
    await flush()
    expect(Object.keys(failed)).toEqual(["32"])
    expect(failed[32].message).toContain("busy")
  })
  it("retries the text of a crashed worker and keeps the others' work", async () => {
    const { send, finished, failed } = await load()
    const texts = Array.from({ length: 8 }, (_, i) => `${i}`)
    for (const text of texts) send(text, { background: true })
    FakeWorker.all[1].onerror?.()
    for (let i = 0; i < 8; i++) {
      for (const worker of running()) worker.answer()
      await flush()
    }
    expect([...finished].sort()).toEqual(texts)
    expect(failed).toEqual({})
    expect(running()).toHaveLength(3)
  })
  it("carries on with fewer copies when an extra one cannot load", async () => {
    const { send, finished, failed } = await load()
    const texts = Array.from({ length: 8 }, (_, i) => `${i}`)
    for (const text of texts) send(text, { background: true })
    const [first, ...extra] = FakeWorker.all
    for (const worker of extra) worker.fail()
    expect(running()).toEqual([first])
    for (let i = 0; i < 8; i++) {
      first.answer()
      await flush()
    }
    expect([...finished].sort()).toEqual(texts)
    expect(failed).toEqual({})
  })
  it("gives up on a text after its second failure", async () => {
    const { send, failed } = await load()
    send("bad")
    FakeWorker.all[0].fail()
    FakeWorker.all[1].fail()
    await flush()
    expect(failed.bad.message).toContain("generation failed")
    expect(FakeWorker.all).toHaveLength(2)
  })
  it("frees extra copies while questions keep the first one loaded", async () => {
    const { send } = await load()
    for (let i = 0; i < 8; i++) send(`${i}`, { background: true })
    for (let i = 0; i < 2; i++) for (const worker of running()) worker.answer()
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10_000)
      send(`q${i}`)
      FakeWorker.all[0].answer()
    }
    expect(running()).toEqual([FakeWorker.all[0]])
  })
})

describe("ranking passages", () => {
  const passages = Array.from({ length: 6 }, (_, i) => `${i}`)
  const rank = async (options: { signal?: AbortSignal; budgetMs?: number }) => {
    const { rankInNativeWorker } = await import("../worker-client")
    const result = rankInNativeWorker("why", passages, {
      budgetMs: 2_000,
      ...options
    })
    result.catch(() => undefined)
    await flush()
    /** Wrapped, or awaiting this would wait for the scores. */
    return { result }
  }
  /** Each passage is scored by its own number. */
  const rateAll = () => {
    for (const worker of running())
      if (worker.current) {
        const { text } = worker.current
        worker.rate(Number(text))
      }
  }

  it("shares the passages out and returns the scores in their order", async () => {
    machine(2)
    const { result } = await rank({})
    for (let i = 0; i < 6; i++) {
      await flush()
      rateAll()
    }
    expect(await result).toEqual([0, 1, 2, 3, 4, 5])
    expect(FakeWorker.all).toHaveLength(2)
    expect(FakeWorker.all[0].postMessage).toHaveBeenCalledWith({
      id: expect.any(String),
      query: "why",
      text: "0"
    })
  })

  it("returns the first scores without gaps when time runs out", async () => {
    machine(2)
    const { result } = await rank({ budgetMs: 500 })
    await flush()
    const [slow, fast] = FakeWorker.all
    slow.rate(0)
    await flush()
    /** The second worker never answers "1", so later scores are of no use. */
    slow.rate(2)
    await flush()
    expect(fast.texts).toEqual(["1"])
    await vi.advanceTimersByTimeAsync(500)
    expect(await result).toEqual([0])
  })

  it("fails without dropping the worker when the model cannot score", async () => {
    machine(2)
    const { result } = await rank({})
    await flush()
    FakeWorker.all[0].fail()
    await expect(result).rejects.toThrow("Please retry")
    expect(running()).toHaveLength(2)
  })

  it("stops when the turn is cancelled", async () => {
    const controller = new AbortController()
    const { result } = await rank({ signal: controller.signal })
    await flush()
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
  })
})

describe("threads", () => {
  const urls = () => FakeWorker.addresses.splice(0)
  beforeEach(() => {
    FakeWorker.addresses = []
    vi.stubGlobal("crossOriginIsolated", true)
  })

  it("runs one worker with threads where the page may share memory", async () => {
    machine(8, 8)
    const { send } = await load()
    for (const text of ["a", "b", "c", "d"]) send(text)
    expect(FakeWorker.all).toHaveLength(1)
    expect(urls()).toEqual([expect.stringMatching(/\?threads=4$/)])
  })

  it("uses the number the user picked", async () => {
    const { chooseBundledWorkers } = await import("../pool-size")
    chooseBundledWorkers(2)
    const { send } = await load()
    send("a")
    expect(urls()).toEqual([expect.stringMatching(/\?threads=2$/)])
  })

  it("goes on without them when the first worker never gets to work", async () => {
    const { send, finished } = await load()
    send("a")
    FakeWorker.all[0].onerror?.()
    expect(urls().map((url) => url.includes("threads"))).toEqual([true, false])
    running()[0].answer()
    await flush()
    expect(finished).toEqual(["a"])
  })

  it("goes on without them when the first worker never answers", async () => {
    const { send, finished } = await load()
    send("a")
    await vi.advanceTimersByTimeAsync(60_000)
    send("b")
    expect(urls().map((url) => url.includes("threads"))).toEqual([true, false])
    running()[0].answer()
    await flush()
    expect(finished).toEqual(["b"])
  })
})
