import { z } from "zod"
import { logger } from "@/lib/logger"
import {
  decodeRow,
  decodeRows,
  type RowDecodeContext
} from "@/lib/repositories/row-decoder"
import { query as dbQuery, run as dbRun, saveDatabase } from "@/lib/sqlite/db"

/**
 * Privacy-First Feedback Service
 *
 * Stores user feedback on retrieved chunks to improve future retrieval.
 * All data stored locally in SQLite; queries are hashed for privacy.
 */

export interface ChunkFeedback {
  id?: number
  chunkVectorId: string
  queryHash: string
  wasHelpful: boolean
  timestamp: number
  sessionId?: string
}

export interface AggregatedScore {
  chunkVectorId: string
  totalFeedback: number
  helpfulCount: number
  avgScore: number
}

/** The stored row, decoded rather than asserted. @see row-decoder.ts */
const FeedbackRowSchema = z.object({
  id: z.number(),
  chunk_vector_id: z.string(),
  query_hash: z.string(),
  was_helpful: z.number(),
  timestamp: z.number(),
  session_id: z.string().nullable()
})

/**
 * The aggregate. Every column is nullable because SQL says so: `SUM` over an
 * empty table is NULL, and `chunk_feedback` is empty until a user rates a
 * retrieved chunk — which is the common case, not an edge one.
 */
const FeedbackStatsRowSchema = z.object({
  total: z.number().nullable(),
  helpful: z.number().nullable(),
  unique_chunks: z.number().nullable(),
  unique_queries: z.number().nullable()
})

const TABLE: RowDecodeContext = {
  table: "chunk_feedback",
  operation: "read"
}

class FeedbackService {
  /**
   * Record user feedback for a chunk
   */
  async recordFeedback(
    chunkVectorId: string,
    query: string,
    wasHelpful: boolean,
    sessionId?: string
  ): Promise<void> {
    try {
      const queryHash = await this.hashQuery(query)
      const timestamp = Date.now()

      await dbRun(
        `INSERT INTO chunk_feedback (chunk_vector_id, query_hash, was_helpful, timestamp, session_id)
         VALUES (?, ?, ?, ?, ?)`,
        [
          chunkVectorId,
          queryHash,
          wasHelpful ? 1 : 0,
          timestamp,
          sessionId || null
        ]
      )

      // Ensure feedback is durably persisted so it is available
      // to the options page immediately after collection.
      await saveDatabase()

      logger.info(
        `Recorded feedback for chunk ${chunkVectorId}`,
        "FeedbackService",
        {
          wasHelpful,
          queryHash: queryHash.substring(0, 8)
        }
      )
    } catch (error) {
      logger.error("Failed to record feedback", "FeedbackService", { error })
      throw error
    }
  }

  /**
   * How passages were rated for this question, 0 to 1 with 0.5 as neutral.
   * Smoothed, so one rating does not decide alone. Unrated ones are absent.
   */
  async getFeedbackScores(
    chunkVectorIds: string[],
    query: string
  ): Promise<Map<string, number>> {
    const scores = new Map<string, number>()
    if (chunkVectorIds.length === 0) return scores
    try {
      const rows = await dbQuery(
        `SELECT chunk_vector_id AS id, COUNT(*) AS total, SUM(was_helpful) AS helpful
         FROM chunk_feedback
         WHERE query_hash = ?
           AND chunk_vector_id IN (${chunkVectorIds.map(() => "?").join(", ")})
         GROUP BY chunk_vector_id`,
        [await this.hashQuery(query), ...chunkVectorIds]
      )
      for (const { id, total, helpful } of rows)
        scores.set(String(id), (Number(helpful) + 1) / (Number(total) + 2))
    } catch (error) {
      logger.error("Failed to get feedback scores", "FeedbackService", {
        error
      })
    }
    return scores
  }

  /**
   * Get aggregate quality score for a chunk (across all queries)
   */
  async getAggregateScore(
    chunkVectorId: string
  ): Promise<AggregatedScore | null> {
    try {
      const results = await dbQuery(
        `SELECT * FROM chunk_quality_scores WHERE chunk_vector_id = ?`,
        [chunkVectorId]
      )

      const result = results[0] as
        | {
            chunk_vector_id: string
            total_feedback: number
            helpful_count: number
            avg_score: number
          }
        | undefined

      if (!result) {
        return null
      }

      return {
        chunkVectorId: result.chunk_vector_id,
        totalFeedback: result.total_feedback,
        helpfulCount: result.helpful_count,
        avgScore: result.avg_score
      }
    } catch (error) {
      logger.error("Failed to get aggregate score", "FeedbackService", {
        error
      })
      return null
    }
  }

  /**
   * Export all feedback data (for privacy transparency)
   */
  async exportFeedback(): Promise<ChunkFeedback[]> {
    try {
      const rows = await dbQuery(
        `SELECT id, chunk_vector_id, query_hash, was_helpful, timestamp, session_id
         FROM chunk_feedback
         ORDER BY timestamp DESC`,
        []
      )

      return decodeRows(FeedbackRowSchema, rows, TABLE).map((row) => ({
        id: row.id,
        chunkVectorId: row.chunk_vector_id,
        queryHash: row.query_hash,
        wasHelpful: row.was_helpful === 1,
        timestamp: row.timestamp,
        sessionId: row.session_id ?? undefined
      }))
    } catch (error) {
      logger.error("Failed to export feedback", "FeedbackService", { error })
      throw error
    }
  }

  /**
   * Clear all feedback data
   */
  async clearAllFeedback(): Promise<void> {
    try {
      await dbRun(`DELETE FROM chunk_feedback`, [])
      await saveDatabase()
      logger.info("Cleared all feedback data", "FeedbackService")
    } catch (error) {
      logger.error("Failed to clear feedback", "FeedbackService", { error })
      throw error
    }
  }

  /**
   * Clear feedback for a specific chunk
   */
  async clearFeedbackForChunk(chunkVectorId: string): Promise<void> {
    try {
      await dbRun(`DELETE FROM chunk_feedback WHERE chunk_vector_id = ?`, [
        chunkVectorId
      ])

      logger.info(
        `Cleared feedback for chunk ${chunkVectorId}`,
        "FeedbackService"
      )
    } catch (error) {
      logger.error("Failed to clear chunk feedback", "FeedbackService", {
        error
      })
      throw error
    }
  }

  /**
   * Hash query for privacy (SHA-256)
   */
  private async hashQuery(query: string): Promise<string> {
    const encoder = new TextEncoder()
    const data = encoder.encode(query.toLowerCase().trim())
    const hashBuffer = await crypto.subtle.digest("SHA-256", data)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("")
  }

  /**
   * Get feedback statistics — computed directly from SQLite.
   */
  async getStatistics(): Promise<{
    totalFeedback: number
    helpfulPercentage: number
    uniqueChunks: number
    uniqueQueries: number
  }> {
    try {
      const rows = await dbQuery(
        `SELECT
          COUNT(*) as total,
          SUM(was_helpful) as helpful,
          COUNT(DISTINCT chunk_vector_id) as unique_chunks,
          COUNT(DISTINCT query_hash) as unique_queries
         FROM chunk_feedback`,
        []
      )
      // The tuple assertion this replaces promised a first element; an
      // aggregate that returned no row would have thrown on `stats.total`.
      const stats = rows[0]
        ? decodeRow(FeedbackStatsRowSchema, rows[0], TABLE)
        : null
      const total = stats?.total ?? 0

      return {
        totalFeedback: total,
        helpfulPercentage:
          total > 0 ? ((stats?.helpful ?? 0) / total) * 100 : 0,
        uniqueChunks: stats?.unique_chunks ?? 0,
        uniqueQueries: stats?.unique_queries ?? 0
      }
    } catch (error) {
      logger.error("Failed to get statistics", "FeedbackService", { error })
      return {
        totalFeedback: 0,
        helpfulPercentage: 0,
        uniqueChunks: 0,
        uniqueQueries: 0
      }
    }
  }
}

export const feedbackService = new FeedbackService()
