import { z } from "zod"
import { flushSave, query, run } from "@/lib/sqlite/db"
import { decodeRow, decodeRows, type RowDecodeContext } from "./row-decoder"

const INGESTION_RUN_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled"
] as const

export type IngestionRunStatus = (typeof INGESTION_RUN_STATUSES)[number]

const INGESTION_PHASES = [
  "queued",
  "parsing",
  "registering",
  "embedding",
  "committing",
  "completed",
  "compensating"
] as const

export type IngestionPhase = (typeof INGESTION_PHASES)[number]

export interface IngestionRun {
  id: string
  fileId: string
  knowledgeSetId: string
  fileName: string
  status: IngestionRunStatus
  phase: IngestionPhase
  autoEmbed: boolean
  failure?: string
  createdAt: number
  updatedAt: number
}

/**
 * The stored row, as SQLite hands it back rather than as the application wants
 * it: booleans are integers, absent values are null, and both enums are plain
 * text that a half-applied migration or a newer build could fill with something
 * this version has never heard of.
 */
const IngestionRunRowSchema = z.object({
  id: z.string(),
  fileId: z.string(),
  knowledgeSetId: z.string(),
  fileName: z.string(),
  status: z.enum(INGESTION_RUN_STATUSES),
  phase: z.enum(INGESTION_PHASES),
  autoEmbed: z.number(),
  failure: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number()
})

type IngestionRunRow = z.infer<typeof IngestionRunRowSchema>

const TABLE: RowDecodeContext = { table: "ingestion_runs", operation: "read" }

const parseRun = (row: IngestionRunRow): IngestionRun => ({
  ...row,
  autoEmbed: row.autoEmbed === 1,
  failure: row.failure ?? undefined
})

export const saveIngestionRun = async (value: IngestionRun): Promise<void> => {
  await run(
    `INSERT INTO ingestion_runs
      (id, fileId, knowledgeSetId, fileName, status, phase, autoEmbed, failure, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status = excluded.status,
       phase = excluded.phase,
       failure = excluded.failure,
       updatedAt = excluded.updatedAt`,
    [
      value.id,
      value.fileId,
      value.knowledgeSetId,
      value.fileName,
      value.status,
      value.phase,
      value.autoEmbed ? 1 : 0,
      value.failure ?? null,
      value.createdAt,
      value.updatedAt
    ]
  )
  await flushSave()
}

/** Row presence proves ownership even when its checkpoint cannot decode. */
export const hasIngestionRun = async (id: string): Promise<boolean> => {
  const rows = await query(
    "SELECT 1 FROM ingestion_runs WHERE id = ? LIMIT 1",
    [id]
  )
  return rows.length > 0
}

export const getIngestionRun = async (
  id: string
): Promise<IngestionRun | null> => {
  const rows = await query(
    `SELECT id, fileId, knowledgeSetId, fileName, status, phase,
      autoEmbed, failure, createdAt, updatedAt
     FROM ingestion_runs WHERE id = ?`,
    [id]
  )
  const row = rows[0]
    ? decodeRow(IngestionRunRowSchema, rows[0], TABLE)
    : undefined
  return row ? parseRun(row) : null
}

export const listIncompleteIngestionRuns = async (): Promise<
  IngestionRun[]
> => {
  const rows = await query(
    `SELECT id, fileId, knowledgeSetId, fileName, status, phase,
      autoEmbed, failure, createdAt, updatedAt
     FROM ingestion_runs
     WHERE status IN ('queued', 'running')
     ORDER BY createdAt ASC`
  )
  return decodeRows(IngestionRunRowSchema, rows, TABLE).map(parseRun)
}

/**
 * Files whose latest automatic indexing finished with a failure. Their text is
 * registered without passages, so the library keeps them listed for a retry
 * after the page that uploaded them is gone.
 */
export const listFailedIndexingFileIds = async (): Promise<string[]> => {
  const rows = await query(
    `SELECT r.fileId AS fileId FROM ingestion_runs r
     WHERE r.autoEmbed = 1 AND r.status = 'completed' AND r.failure IS NOT NULL
       AND r.createdAt = (
         SELECT MAX(createdAt) FROM ingestion_runs WHERE fileId = r.fileId
       )`
  )
  return rows.flatMap((row) =>
    typeof row.fileId === "string" ? [row.fileId] : []
  )
}
