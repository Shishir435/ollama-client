import { DEFAULT_PROMPT_TEMPLATES, STORAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import type { SqlExecutor } from "@/lib/sqlite/db"
import {
  flushSave,
  initSQLite,
  query,
  run,
  withTransaction
} from "@/lib/sqlite/db"
import {
  REPAIR_RESEARCH_OUTLINE_PARAMS,
  REPAIR_RESEARCH_OUTLINE_SQL
} from "@/lib/sqlite/migrations/repair-research-outline-prompt"
import { parseLegacyPromptTemplate } from "@/lib/storage/legacy-prompt-templates"
import type { PromptTemplate } from "@/types/ui-state"
import { PromptTemplateSchema } from "@/types/ui-state.schemas"

type RowValue = string | number | null | Uint8Array
type Row = Record<string, RowValue>

const PREVIOUS_MARKER = "prompt_templates.storage_sync_migrated.v1"
const MIGRATION_MARKER = "prompt_templates.storage_sync_migrated.v2"
const LEGACY_PROMPT_KEY = "ollama-prompt-templates"

const listeners = new Set<() => void>()
const channel =
  typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel("page-assist-prompt-templates")

channel?.addEventListener("message", () => {
  for (const listener of listeners) listener()
})

const notify = () => {
  for (const listener of listeners) listener()
  channel?.postMessage("changed")
}

const normalize = (value: unknown): PromptTemplate | null => {
  const parsed = PromptTemplateSchema.safeParse(value)
  return parsed.success ? (parsed.data as PromptTemplate) : null
}

const fromRow = (row: Row): PromptTemplate | null => {
  let tags: unknown
  try {
    tags = typeof row.tags === "string" ? JSON.parse(row.tags) : undefined
  } catch {
    tags = undefined
  }
  return normalize({
    id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    category: row.category ?? undefined,
    systemPrompt: row.systemPrompt ?? undefined,
    userPrompt: row.userPrompt,
    tags,
    createdAt: row.createdAt,
    usageCount: row.usageCount
  })
}

const insert = async (
  template: PromptTemplate,
  sortOrder: number,
  executor: Pick<SqlExecutor, "run"> = { run }
) => {
  const valid = normalize(template)
  if (!valid) throw new Error("Invalid prompt template")
  await executor.run(
    `INSERT OR REPLACE INTO prompt_templates
     (id, title, description, category, systemPrompt, userPrompt, tags, createdAt, usageCount, sortOrder)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      valid.id,
      valid.title,
      valid.description ?? null,
      valid.category ?? null,
      valid.systemPrompt ?? null,
      valid.userPrompt,
      valid.tags?.length ? JSON.stringify(valid.tags) : null,
      valid.createdAt?.getTime() ?? Date.now(),
      valid.usageCount ?? 0,
      sortOrder
    ]
  )
}

interface LegacyTemplates {
  templates: PromptTemplate[]
  /** Entries the schema rejected. Never silently discarded — see below. */
  dropped: number
}

const parseLibrary = (source: unknown): LegacyTemplates => {
  if (!Array.isArray(source))
    return { templates: [], dropped: source === undefined ? 0 : 1 }
  const templates = source
    .map(parseLegacyPromptTemplate)
    .filter((template) => template !== null)
  return { templates, dropped: source.length - templates.length }
}

/** Two snapshots of the same prompt may have different usage counts and dates. */
const promptVersion = (template: PromptTemplate): string =>
  JSON.stringify([
    template.id,
    template.title,
    template.description,
    template.category,
    template.systemPrompt,
    template.userPrompt,
    template.tags ?? []
  ])

const readLegacyTemplates = async (upgraded: boolean) => {
  const providerKey = STORAGE_KEYS.PROVIDER.PROMPT_TEMPLATES
  const preferred = await plasmoSyncStorage.get<unknown>(providerKey)
  // v1 used the pre-provider key only when the preferred key was absent.
  // A retained copy of its source cannot tell us which rows were later deleted.
  if (upgraded && preferred === undefined)
    return { templates: [], dropped: 0, keys: [] }

  const provider = parseLibrary(preferred)
  const older = parseLibrary(
    await plasmoSyncStorage.get<unknown>(LEGACY_PROMPT_KEY)
  )
  if (upgraded) {
    const processed = new Set(provider.templates.map(promptVersion))
    return {
      templates: older.templates.filter(
        (entry) => !processed.has(promptVersion(entry))
      ),
      dropped: older.dropped,
      keys: [LEGACY_PROMPT_KEY]
    }
  }
  return {
    templates: [...provider.templates, ...older.templates],
    dropped: provider.dropped + older.dropped,
    keys: [providerKey, LEGACY_PROMPT_KEY]
  }
}

let migrationPromise: Promise<void> | null = null

export const ensurePromptTemplatesMigrated = async (): Promise<void> => {
  if (migrationPromise) return migrationPromise
  migrationPromise = (async () => {
    await initSQLite()
    const existingMarker = await query(
      "SELECT value FROM kv_store WHERE key = ? LIMIT 1",
      [MIGRATION_MARKER]
    )
    if (existingMarker.length > 0) return

    const previous = await query(
      "SELECT value FROM kv_store WHERE key = ? LIMIT 1",
      [PREVIOUS_MARKER]
    )
    const upgraded = previous.length > 0
    const legacy = await readLegacyTemplates(upgraded)
    let migrated = false

    await withTransaction(async (transaction) => {
      const marker = await transaction.query(
        "SELECT value FROM kv_store WHERE key = ? LIMIT 1",
        [MIGRATION_MARKER]
      )
      if (marker.length > 0) return

      const existing = await transaction.query(
        "SELECT * FROM prompt_templates ORDER BY sortOrder"
      )
      const ids = new Set(existing.map((row) => String(row.id)))
      const versions = new Set<string>()
      for (const row of existing) {
        const template = fromRow(row)
        if (template) versions.add(promptVersion(template))
      }
      let order =
        existing.reduce(
          (max, row) => Math.max(max, Number(row.sortOrder)),
          -1
        ) + 1
      const seed =
        upgraded || existing.length || legacy.templates.length
          ? legacy.templates
          : DEFAULT_PROMPT_TEMPLATES
      for (const template of seed) {
        const version = promptVersion(template)
        if (versions.has(version)) continue
        const id = ids.has(template.id) ? crypto.randomUUID() : template.id
        await insert({ ...template, id }, order++, transaction)
        ids.add(id)
        versions.add(version)
      }
      // A legacy library saved before the fix can carry the corrupted default.
      await transaction.run(
        REPAIR_RESEARCH_OUTLINE_SQL,
        REPAIR_RESEARCH_OUTLINE_PARAMS
      )
      await transaction.run(
        "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)",
        [MIGRATION_MARKER, "complete"]
      )
      migrated = true
    })

    await flushSave()
    if (!migrated) return

    /*
     * Removing the legacy keys destroys the only other copy, so it is gated on
     * having carried everything across. A template the schema rejected is not
     * a template the user agreed to lose, so the source is retained as a
     * recovery artifact and the count is logged. The marker still commits —
     * re-importing on the next read would duplicate what did migrate — so this
     * is a deliberate trade: a stale sync key keeps consuming quota (the thing
     * this migration exists to reclaim) in exchange for the data remaining
     * recoverable.
     *
     * The all-invalid case is why the gate matters: `templates.length === 0`
     * seeds the built-in defaults above, so deleting here would silently
     * replace the user's library with stock content and leave nothing behind.
     */
    if (legacy.dropped > 0) {
      logger.warn(
        "Kept legacy prompt-template storage: some entries failed validation",
        "PromptTemplates",
        { dropped: legacy.dropped, migrated: legacy.templates.length }
      )
      return
    }

    await Promise.allSettled(
      legacy.keys.map((key) => plasmoSyncStorage.remove(key))
    )
  })().catch((error) => {
    migrationPromise = null
    throw error
  })
  return migrationPromise
}

export const listPromptTemplates = async (): Promise<PromptTemplate[]> => {
  await ensurePromptTemplatesMigrated()
  const rows = await query(
    "SELECT * FROM prompt_templates ORDER BY sortOrder ASC, createdAt ASC"
  )
  return rows
    .map(fromRow)
    .filter((template): template is PromptTemplate => template !== null)
}

export const addPromptTemplate = async (
  template: PromptTemplate
): Promise<void> => {
  await ensurePromptTemplatesMigrated()
  await withTransaction(async (transaction) => {
    const rows = await transaction.query(
      "SELECT COALESCE(MAX(sortOrder), -1) + 1 AS nextOrder FROM prompt_templates"
    )
    await insert(template, Number(rows[0]?.nextOrder ?? 0), transaction)
  })
  await flushSave()
  notify()
}

export const updatePromptTemplate = async (
  id: string,
  updated: Partial<PromptTemplate>
): Promise<void> => {
  await ensurePromptTemplatesMigrated()
  let changed = false
  await withTransaction(async (transaction) => {
    const rows = await transaction.query(
      "SELECT * FROM prompt_templates WHERE id = ? LIMIT 1",
      [id]
    )
    const current = rows[0] ? fromRow(rows[0]) : null
    if (!current) return

    const next = normalize({ ...current, ...updated, id })
    if (!next) throw new Error("Invalid prompt template update")
    await transaction.run(
      `UPDATE prompt_templates
       SET title = ?, description = ?, category = ?, systemPrompt = ?,
           userPrompt = ?, tags = ?, createdAt = ?, usageCount = ?
       WHERE id = ?`,
      [
        next.title,
        next.description ?? null,
        next.category ?? null,
        next.systemPrompt ?? null,
        next.userPrompt,
        next.tags?.length ? JSON.stringify(next.tags) : null,
        next.createdAt?.getTime() ?? Date.now(),
        next.usageCount ?? 0,
        id
      ]
    )
    changed = true
  })
  if (!changed) return
  await flushSave()
  notify()
}

export const deletePromptTemplate = async (id: string): Promise<void> => {
  await ensurePromptTemplatesMigrated()
  await run("DELETE FROM prompt_templates WHERE id = ?", [id])
  await flushSave()
  notify()
}

export const incrementPromptTemplateUsage = async (
  id: string
): Promise<void> => {
  await ensurePromptTemplatesMigrated()
  await run(
    "UPDATE prompt_templates SET usageCount = usageCount + 1 WHERE id = ?",
    [id]
  )
  await flushSave()
  notify()
}

export const importPromptTemplates = async (
  templates: PromptTemplate[]
): Promise<void> => {
  await ensurePromptTemplatesMigrated()
  await withTransaction(async (transaction) => {
    const rows = await transaction.query(
      "SELECT COALESCE(MAX(sortOrder), -1) + 1 AS nextOrder FROM prompt_templates"
    )
    let order = Number(rows[0]?.nextOrder ?? 0)
    for (const template of templates) {
      await insert(template, order++, transaction)
    }
  })
  await flushSave()
  notify()
}

export const replacePromptTemplates = async (
  templates: PromptTemplate[]
): Promise<void> => {
  await ensurePromptTemplatesMigrated()
  await withTransaction(async (transaction) => {
    await transaction.run("DELETE FROM prompt_templates")
    for (const [index, template] of templates.entries()) {
      await insert(template, index, transaction)
    }
  })
  await flushSave()
  notify()
}

export const subscribePromptTemplates = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const logPromptTemplateError = (error: unknown) => {
  logger.error("Prompt template persistence failed", "PromptTemplates", {
    error
  })
}
