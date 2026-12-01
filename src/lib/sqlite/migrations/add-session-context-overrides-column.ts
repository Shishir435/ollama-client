import { logger } from "@/lib/logger"
import type { MigrationDatabase } from "./database"

/**
 * Idempotent migration ensuring `sessions.contextOverrides` exists: a JSON
 * object holding the context switches (page, knowledge, web search) the user
 * set for that chat. `NULL` (every existing chat) and an absent key both mean
 * "follow the device default", which is what every chat did before the switches
 * became per chat.
 */
export const ensureSessionsContextOverridesColumn = (
  db: MigrationDatabase
): void => {
  const stmt = db.prepare("PRAGMA table_info(sessions)")
  const columns: string[] = []
  while (stmt.step()) {
    const row = stmt.getAsObject() as { name?: string }
    if (row.name) columns.push(row.name)
  }
  stmt.free()

  if (columns.includes("contextOverrides")) return
  logger.info(
    "Adding `contextOverrides` column to sessions table",
    "SQLite/migrations"
  )
  db.run("ALTER TABLE sessions ADD COLUMN contextOverrides TEXT")
}
