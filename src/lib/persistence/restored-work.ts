import {
  compactedTurnRequest,
  TERMINAL_TURN_STATUSES
} from "@ollama-client/contracts/turns"
import type { Database } from "@sqlite.org/sqlite-wasm"

const finished = TERMINAL_TURN_STATUSES.map((status) => `'${status}'`).join(",")

/**
 * A backup made while an answer was being written, or a model downloaded, says
 * that work is unfinished. The next start would take it up again: ask the model
 * a question from the day of the backup, or download gigabytes. Settle it as
 * part of the restore, before anything can read it. The text an answer had is
 * kept and marked as interrupted by the usual sweep.
 */
export const settleRestoredWork = (db: Database): void => {
  const now = Date.now()
  db.transaction(() => {
    db.exec({
      sql: `UPDATE turn_runs SET status = 'cancelled', request = ?, updatedAt = ?
             WHERE status NOT IN (${finished})`,
      bind: [JSON.stringify(compactedTurnRequest(now)), now]
    })
    db.exec("DELETE FROM tool_loop_runs")
    db.exec({
      sql: `UPDATE model_pull_runs SET status = 'cancelled', updatedAt = ?
             WHERE status IN ('queued', 'running')`,
      bind: [now]
    })
  })
}
