import { z } from "zod"

export const IngestionStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled"
])

export const IngestionPhaseSchema = z.enum([
  "queued",
  "parsing",
  "registering",
  "embedding",
  "committing",
  "completed",
  "compensating"
])

/**
 * Staged parser output returned to the application before it acknowledges and
 * releases the durable job. Bounds keep a malformed worker result from
 * crossing the RPC boundary as unbounded content.
 */
export const ProcessedFileSchema = z
  .object({
    text: z.string().max(20_000_000),
    chunks: z.array(z.string().max(2_000_000)).max(100_000).optional(),
    pages: z
      .array(
        z
          .object({
            pageNumber: z.number().int().positive(),
            text: z.string().max(2_000_000)
          })
          .strict()
      )
      .max(100_000)
      .optional(),
    metadata: z
      .object({
        fileName: z.string().min(1).max(1000),
        fileType: z.string().max(500),
        fileSize: z.number().int().nonnegative(),
        pageCount: z.number().int().nonnegative().optional(),
        processedAt: z.number().int().nonnegative(),
        fileId: z.string().min(1).max(500),
        knowledgeSetId: z.string().min(1).max(500),
        processingTime: z.number().nonnegative().optional()
      })
      .strict()
  })
  .strict()

export const IngestionSubmitRequestSchema = z
  .object({
    jobId: z.string().uuid()
  })
  .strict()

/**
 * Background search indexing, tracked apart from the file itself: a file is
 * usable once its text is registered, and indexing may finish later or fail
 * without taking the file with it.
 */
export const IngestionIndexingSchema = z.enum(["pending", "done", "failed"])

/**
 * Recoverable ingestion snapshot shared by submit, get, and cancel. Status is
 * durable job state; phase identifies the last safe resume/compensation seam.
 */
export const IngestionJobResultSchema = z
  .object({
    jobId: z.string().uuid(),
    fileId: z.string(),
    status: IngestionStatusSchema,
    phase: IngestionPhaseSchema,
    /** On a completed job, `failure` names why indexing (not the file) failed. */
    failure: z.string().max(4000).optional(),
    /** Absent when the job does not index (auto-embed off) or failed outright. */
    indexing: IngestionIndexingSchema.optional(),
    processedFile: ProcessedFileSchema.optional()
  })
  .strict()

export const IngestionSubmitResultSchema = IngestionJobResultSchema
export const IngestionGetRequestSchema = z
  .object({
    jobId: z.string().uuid(),
    /** Skip the parse result: a caller already holding it only needs status. */
    omitResult: z.literal(true).optional()
  })
  .strict()
export const IngestionGetResultSchema = IngestionJobResultSchema
export const IngestionCancelRequestSchema = z
  .object({ jobId: z.string().uuid() })
  .strict()
export const IngestionCancelResultSchema = IngestionJobResultSchema
/**
 * Releases a consumed result, or unclaimed staging on an explicit cleanup request.
 * The background serializes unclaimed cleanup with admission and recovery.
 * Reads never release the only copy: a dropped response remains recoverable.
 */
export const IngestionAckRequestSchema = z
  .object({
    jobId: z.string().uuid(),
    /** Release staging only if neither submission nor recovery has claimed it. */
    unclaimedOnly: z.literal(true).optional()
  })
  .strict()
export const IngestionAckResultSchema = z
  .object({
    jobId: z.string().uuid(),
    released: z.boolean()
  })
  .strict()

export type IngestionSubmitRequest = z.infer<
  typeof IngestionSubmitRequestSchema
>
export type IngestionIndexing = z.infer<typeof IngestionIndexingSchema>
export type IngestionJobResult = z.infer<typeof IngestionJobResultSchema>
export type IngestionSubmitResult = z.infer<typeof IngestionSubmitResultSchema>
export type IngestionGetRequest = z.infer<typeof IngestionGetRequestSchema>
export type IngestionGetResult = z.infer<typeof IngestionGetResultSchema>
export type IngestionCancelRequest = z.infer<
  typeof IngestionCancelRequestSchema
>
export type IngestionCancelResult = z.infer<typeof IngestionCancelResultSchema>
export type IngestionAckRequest = z.infer<typeof IngestionAckRequestSchema>
export type IngestionAckResult = z.infer<typeof IngestionAckResultSchema>
