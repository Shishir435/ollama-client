import { z } from "zod"
import { browser } from "@/lib/browser-api"
import { bundledPoolSize } from "./pool-size"

const replySchema = z
  .object({
    id: z.string(),
    vector: z.array(z.number().finite()).length(384).optional(),
    error: z.string().optional()
  })
  .strict()

export interface NativeEmbeddingOptions {
  signal?: AbortSignal
  /** Indexing work. It waits while a question needs the model. */
  background?: boolean
}

interface Job {
  id: string
  text: string
  background: boolean
  queuedAt: number
  retried: boolean
  resolve: (vector: number[]) => void
  reject: (error: Error) => void
}

interface PoolWorker {
  worker: Worker
  /** Kept after a cancel until the worker answers: it is still busy. */
  job?: Job
  /** Has returned a vector, so the model is known to have loaded. */
  proven: boolean
  timer?: ReturnType<typeof setTimeout>
}

/**
 * The loaded model holds over 100 MB, so each copy goes soon after its last
 * text. Loading it again takes well under a second.
 */
const IDLE_RELEASE_MS = 30_000
const INFERENCE_TIMEOUT_MS = 60_000
/** Most unfinished texts of each kind, so indexing never uses up a question's room. */
const MAX_PENDING = 32
/** Past this, indexing takes the next turn, or steady questions would time it out. */
const STARVED_AFTER_MS = 20_000

/** Idle workers are taken from the front, so extra copies fall idle and go. */
const pool: PoolWorker[] = []
const waiting: Job[] = []
const unfinished = new Set<Job>()
/** Lowered when a copy fails while others run: the machine may be out of memory. */
let poolLimit: number | undefined

const poolSize = (): number =>
  Math.min(bundledPoolSize(), poolLimit ?? Number.POSITIVE_INFINITY)

const remove = (member: PoolWorker): void => {
  clearTimeout(member.timer)
  member.worker.terminate()
  pool.splice(pool.indexOf(member), 1)
  if (!pool.length) poolLimit = undefined
}

const settle = (member: PoolWorker): void => {
  clearTimeout(member.timer)
  member.job = undefined
  member.timer = setTimeout(() => remove(member), IDLE_RELEASE_MS)
  dispatch()
}

/** Drops one worker. Its text gets a second try; the others keep working. */
const lose = (member: PoolWorker, reason: string): void => {
  if (!pool.includes(member)) return
  const { job } = member
  remove(member)
  if (pool.length) poolLimit = pool.length
  if (job && unfinished.has(job)) {
    if (job.retried) job.reject(new Error(reason))
    else {
      job.retried = true
      waiting.unshift(job)
    }
  }
  dispatch()
}

const receive = (member: PoolWorker, data: unknown): void => {
  const reply = replySchema.safeParse(data)
  if (!reply.success) {
    lose(member, "Bundled embedding worker stopped. Please retry.")
    return
  }
  const { job } = member
  if (!job || job.id !== reply.data.id) return
  const failure = "Bundled embedding generation failed. Please retry."
  if (reply.data.vector) {
    member.proven = true
    job.resolve(reply.data.vector)
  } else if (unfinished.has(job) && !member.proven) {
    /** Probably the model did not load. Kept, it would fail every text it took. */
    lose(member, failure)
    return
  } else job.reject(new Error(failure))
  settle(member)
}

const startWorker = (): PoolWorker => {
  const worker = new Worker(
    browser.runtime.getURL("assets/embeddings/worker.mjs"),
    { type: "module" }
  )
  const member: PoolWorker = { worker, proven: false }
  const stopped = () =>
    lose(member, "Bundled embedding worker stopped. Please retry.")
  worker.onerror = stopped
  worker.onmessageerror = stopped
  worker.onmessage = ({ data }) => receive(member, data)
  pool.push(member)
  return member
}

/** Questions first, in order; indexing when none waits or it has waited too long. */
const takeNext = (): Job => {
  const indexing = waiting.find((job) => job.background)
  const starved = indexing && Date.now() - indexing.queuedAt >= STARVED_AFTER_MS
  const next =
    (starved ? indexing : waiting.find((job) => !job.background)) ?? waiting[0]
  waiting.splice(waiting.indexOf(next), 1)
  return next
}

const run = (member: PoolWorker, job: Job): void => {
  clearTimeout(member.timer)
  member.job = job
  member.timer = setTimeout(() => {
    job.reject(
      new DOMException(
        "Bundled embedding inference timed out. Please retry.",
        "TimeoutError"
      )
    )
    remove(member)
    dispatch()
  }, INFERENCE_TIMEOUT_MS)
  member.worker.postMessage({ id: job.id, text: job.text })
}

const dispatch = (): void => {
  /** The user can pick fewer workers while more are loaded. */
  for (const member of pool.filter((candidate) => !candidate.job).reverse())
    if (pool.length > poolSize()) remove(member)
  while (waiting.length) {
    let member = pool.find((candidate) => !candidate.job)
    if (!member) {
      /** One text waiting per worker is not worth loading another copy for. */
      if (pool.length && waiting.length <= pool.length) return
      if (pool.length >= poolSize()) return
      try {
        member = startWorker()
      } catch (error) {
        if (pool.length) {
          poolLimit = pool.length
          return
        }
        takeNext().reject(error as Error)
        continue
      }
    }
    run(member, takeNext())
  }
}

const cancel = (job: Job): void => {
  unfinished.delete(job)
  const place = waiting.indexOf(job)
  if (place !== -1) waiting.splice(place, 1)
  else
    pool
      .find((member) => member.job === job)
      ?.worker.postMessage({ id: job.id, cancel: true })
  job.reject(new DOMException("Cancelled", "AbortError"))
}

/**
 * Embeds one text in a small pool of workers, one text at a time in each. One
 * worker serves single texts; more start only when texts queue up. No model
 * code runs in the UI thread.
 */
export const generateInNativeWorker = async (
  text: string,
  { signal, background = false }: NativeEmbeddingOptions = {}
): Promise<number[]> => {
  signal?.throwIfAborted()
  const sameKind = [...unfinished].filter(
    (job) => job.background === background
  )
  if (sameKind.length >= MAX_PENDING)
    throw new Error("Bundled embeddings are busy. Please retry.")
  let resolve!: Job["resolve"]
  let reject!: Job["reject"]
  const vector = new Promise<number[]>((onVector, onError) => {
    resolve = onVector
    reject = onError
  })
  const job: Job = {
    id: crypto.randomUUID(),
    text,
    background,
    queuedAt: Date.now(),
    retried: false,
    resolve,
    reject
  }
  const abort = () => cancel(job)
  unfinished.add(job)
  waiting.push(job)
  signal?.addEventListener("abort", abort, { once: true })
  try {
    dispatch()
    return await vector
  } finally {
    unfinished.delete(job)
    signal?.removeEventListener("abort", abort)
    signal?.throwIfAborted()
  }
}
