import type {
  IngestionIndexing,
  IngestionJobResult
} from "@ollama-client/contracts/ingestion-rpc"
import { RpcMethod } from "@ollama-client/contracts/rpc"
import { pdfTextFromPages } from "@/application/file-processing/processors/pdf-processor"
import { abortableDelay } from "@/lib/abortable-delay"
import type { ProcessedFile } from "@/lib/file-processors/types"
import { ingestionPayloadDb } from "@/lib/ingestion/ingestion-payload-db"
import { getActiveKnowledgeSetId } from "@/lib/knowledge/knowledge-sets"
import { logger } from "@/lib/logger"
import { extensionRpcClient } from "@/protocol/extension-client"

/** Background ingestion failure retained for actionable UI feedback. */
export class IngestionFailureError extends Error {}

const createFileId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `file-${crypto.randomUUID()}`
    : `file-${Date.now()}-${Math.random().toString(16).slice(2)}`

const createJobId = (): string => crypto.randomUUID()

/** A disconnected observer can resume with this id; the durable job keeps running. */
export class IngestionObservationError extends Error {
  /** Keep the job id available for reconnection after observation stops. */
  constructor(readonly jobId: string) {
    super("File ingestion is still running. Reconnect to check its result.")
  }
}

const isActive = (job: IngestionJobResult): boolean =>
  job.status === "queued" || job.status === "running"

/**
 * Polls until the job is terminal, or until `until` says the caller has what
 * it needs. `omitResult` stops the parse result riding every poll once held.
 */
const waitForTerminalJob = async (
  initial: IngestionJobResult,
  onStatus?: (job: IngestionJobResult) => void,
  signal?: AbortSignal,
  options: {
    until?: (job: IngestionJobResult) => boolean
    omitResult?: true
  } = {}
): Promise<IngestionJobResult> => {
  let job = initial
  let delay = 250
  let failures = 0
  const deadline = Date.now() + 30 * 60_000
  onStatus?.(job)
  while (isActive(job) && !options.until?.(job)) {
    signal?.throwIfAborted()
    if (Date.now() >= deadline) throw new IngestionObservationError(job.jobId)
    await abortableDelay(Math.min(delay, deadline - Date.now()), signal)
    let next: IngestionJobResult
    try {
      next = await extensionRpcClient.call(
        RpcMethod.IngestionGet,
        {
          jobId: job.jobId,
          ...(options.omitResult && { omitResult: true as const })
        },
        { signal }
      )
    } catch {
      signal?.throwIfAborted()
      failures += 1
      if (failures >= 8) throw new IngestionObservationError(job.jobId)
      delay = Math.min(delay * 2, 5000)
      continue
    }
    failures = 0
    if (next.status !== job.status || next.phase !== job.phase) {
      delay = 250
      onStatus?.(next)
    } else delay = Math.min(delay * 1.5, 3000)
    job = next
  }
  return job
}

export const IngestionClient = {
  async observe(
    jobId: string,
    options: {
      signal?: AbortSignal
      onStatus?: (job: IngestionJobResult) => void
    } = {}
  ): Promise<IngestionJobResult> {
    const initial = await extensionRpcClient.call(
      RpcMethod.IngestionGet,
      { jobId },
      { signal: options.signal }
    )
    return waitForTerminalJob(initial, options.onStatus, options.signal)
  },
  /**
   * Resolves as soon as the file's text is extracted and registered, which is
   * when it can be sent. Indexing for later searches keeps running in the
   * background job; its outcome arrives through `onIndexing` and never rejects
   * the returned promise. `cancelSignal` is the user removing the file: it
   * cancels the durable job and its vectors. `signal` alone (the page leaving)
   * only stops observing, and the job carries on.
   */
  async submitFile(
    file: File,
    options: {
      autoEmbed: boolean
      knowledgeSetId?: string
      retryFileId?: string
      signal?: AbortSignal
      cancelSignal?: AbortSignal
      onStatus?: (job: IngestionJobResult) => void
      onIndexing?: (indexing: IngestionIndexing, failure?: string) => void
    }
  ): Promise<ProcessedFile> {
    options.signal?.throwIfAborted()
    const jobId = createJobId()
    const fileId = options.retryFileId ?? createFileId()
    const knowledgeSetId =
      options.knowledgeSetId ?? (await getActiveKnowledgeSetId())
    const createdAt = Date.now()
    const bytes = await file.arrayBuffer()
    options.signal?.throwIfAborted()

    await ingestionPayloadDb.payloads.put({
      kind: "raw",
      jobId,
      fileId,
      knowledgeSetId,
      fileName: file.name,
      contentType: file.type || "text/plain",
      autoEmbed: options.autoEmbed,
      createdAt,
      bytes,
      lastModified: file.lastModified
    })

    if (options.signal?.aborted) {
      // Startup may already own this staged payload. Only the background can
      // release it while serializing cleanup with submission and recovery.
      await extensionRpcClient
        .call(RpcMethod.IngestionAck, { jobId, unclaimedOnly: true })
        .catch(() => undefined)
      options.signal.throwIfAborted()
    }
    const submitted = await extensionRpcClient.call(RpcMethod.IngestionSubmit, {
      jobId
    })

    const cancelJob = () => {
      void extensionRpcClient
        .call(RpcMethod.IngestionCancel, { jobId })
        .catch(() => undefined)
    }
    options.cancelSignal?.addEventListener("abort", cancelJob, { once: true })
    const stopCancelling = () =>
      options.cancelSignal?.removeEventListener("abort", cancelJob)

    let ready: IngestionJobResult
    try {
      ready = await waitForTerminalJob(
        submitted,
        options.onStatus,
        options.signal,
        { until: (job) => job.processedFile !== undefined }
      )
    } catch (error) {
      stopCancelling()
      throw error
    }
    if (
      !ready.processedFile &&
      (ready.status !== "completed" || ready.failure)
    ) {
      stopCancelling()
      throw new IngestionFailureError(
        ready.failure ||
          (ready.status === "cancelled"
            ? "File ingestion was cancelled"
            : "File ingestion failed")
      )
    }
    if (!ready.processedFile) {
      stopCancelling()
      throw new Error("Completed ingestion result is unavailable")
    }
    const { processedFile } = ready
    const result: ProcessedFile = processedFile.pages?.length
      ? { ...processedFile, text: pdfTextFromPages(processedFile.pages) }
      : processedFile

    // The staged copy is released only once the job is terminal: recovery
    // replays embedding from it, and a dropped response stays re-readable.
    const settle = async (job: IngestionJobResult) => {
      stopCancelling()
      await extensionRpcClient
        .call(RpcMethod.IngestionAck, { jobId: job.jobId })
        .catch(() => undefined)
      if (job.indexing && job.indexing !== "pending")
        options.onIndexing?.(job.indexing, job.failure)
    }
    if (!isActive(ready)) {
      await settle(ready)
      return result
    }
    if (ready.indexing) options.onIndexing?.(ready.indexing)
    void waitForTerminalJob(ready, undefined, options.signal, {
      omitResult: true
    })
      .then(settle)
      .catch((error) => {
        stopCancelling()
        // Observation ended (page left, or the job outlived our deadline).
        // The durable job is untouched and keeps indexing.
        logger.warn(
          "Stopped observing background indexing",
          "IngestionClient",
          {
            jobId,
            error
          }
        )
      })
    return result
  }
}
