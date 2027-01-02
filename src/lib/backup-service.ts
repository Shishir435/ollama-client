import { exportDB, importInto, peakImportFile } from "dexie-export-import"
import JSZip from "jszip"
import { z } from "zod"
import { browser } from "@/lib/browser-api"
import { PromptTemplateSchema, ThemeSchema } from "@/types/ui-state.schemas"
import { MESSAGE_KEYS, STORAGE_KEYS } from "./constants"
import { upgradeRestoredVectors, vectorDb } from "./embeddings/db"
import { createAppError, getErrorMessage } from "./error-utils"
import {
  KnowledgeFileRecordSchema,
  KnowledgeSetRecordSchema,
  knowledgeDb
} from "./knowledge/knowledge-sets"
import { logger } from "./logger"
import { resetVectorFormatMigration } from "./migration/vector-format-migration"
import { ModelConfigMapSchema } from "./model-config-utils"
import { PersistenceError } from "./persistence/errors"
import { validateProviderConfigs } from "./providers/provider-config-schema"
import { type ProviderConfig, ProviderStorageKey } from "./providers/types"
import { safeJsonParse } from "./safe-json-parse"
import {
  exportPersistedDatabaseBytes,
  flushSave,
  importDatabaseBytes
} from "./sqlite/db"
import { importPortableStorageTransaction } from "./storage/backup-import-transaction"
import {
  BACKUP_MANIFEST_VERSION,
  SUPPORTED_BACKUP_MANIFEST_VERSIONS,
  selectPortableStorageData
} from "./storage/backup-storage-policy"
import { KNOWLEDGE_SETTINGS } from "./storage/knowledge-settings"
import { LegacyPromptTemplatesSchema } from "./storage/legacy-prompt-templates"
import { withModelPreferenceImportLock } from "./storage/model-preference-import-lock"
import { overflowKey, portableOverflowKeys } from "./storage/portable-overflow"
import { getSettingDescriptor } from "./storage/setting-registry"

const BackupManifestSchema = z.object({
  version: z.number().int().positive(),
  timestamp: z.string().optional(),
  appVersion: z.string().optional()
})

const StorageObjectSchema = z.record(z.string(), z.unknown())
const DexieTableDataSchema = z.object({
  tableName: z.string().min(1),
  inbound: z.boolean(),
  rows: z.array(z.unknown())
})
const DexieExportSchema = z.object({
  formatName: z.literal("dexie"),
  formatVersion: z.literal(1),
  data: z.object({
    databaseName: z.string().min(1),
    databaseVersion: z.number().positive().finite(),
    tables: z.array(
      z.object({
        name: z.string().min(1),
        schema: z.string(),
        rowCount: z.number().int().nonnegative()
      })
    ),
    data: z.array(DexieTableDataSchema)
  })
})
const ProviderMappingsSchema = z.record(z.string().min(1), z.string().min(1))
const ZustandThemeSchema = z.object({
  state: z.object({ theme: ThemeSchema }).passthrough()
})
const ShortcutSchema = z
  .object({
    id: z.string().min(1),
    label: z.string(),
    description: z.string(),
    category: z.enum(["navigation", "actions", "toggles"]),
    defaultKey: z.string(),
    key: z.string()
  })
  .passthrough()
const ZustandShortcutsSchema = z.object({
  state: z
    .object({ shortcuts: z.record(z.string().min(1), ShortcutSchema) })
    .passthrough()
})
const LegacySettingSchemas = new Map<string, z.ZodType>([
  ["selected-ollama-model", z.string().min(1)],
  ["ollama-prompt-templates", LegacyPromptTemplatesSchema],
  ["ollama-model-config", ModelConfigMapSchema],
  ["ollama-base-url", z.string().min(1)]
])
const PortableSettingSchemas = new Map<string, z.ZodType>([
  [STORAGE_KEYS.PROVIDER.BASE_URL, z.string()],
  [STORAGE_KEYS.LANGUAGE, z.string().min(1)],
  [STORAGE_KEYS.PROVIDER.SELECTED_MODEL, z.string()],
  [STORAGE_KEYS.PROVIDER.SELECTION_CONFLICT_MODEL, z.string().nullable()],
  [STORAGE_KEYS.PROVIDER.PROMPT_TEMPLATES, z.array(PromptTemplateSchema)],
  [STORAGE_KEYS.PROVIDER.FAVICON_LOOKUP, z.boolean()],
  [STORAGE_KEYS.PROVIDER.CATALOG_REFRESH_MS, z.number().finite().nonnegative()],
  [STORAGE_KEYS.THEME.PREFERENCE, z.union([ThemeSchema, ZustandThemeSchema])],
  [STORAGE_KEYS.SHORTCUTS, ZustandShortcutsSchema],
  [STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS, z.array(z.string())],
  [STORAGE_KEYS.TTS.RATE, z.number().finite()],
  [STORAGE_KEYS.TTS.PITCH, z.number().finite()],
  [STORAGE_KEYS.TTS.VOICE_URI, z.string()],
  [STORAGE_KEYS.EMBEDDINGS.SELECTED_MODEL, z.string().min(1)],
  [STORAGE_KEYS.EMBEDDINGS.GLOBAL_AUTO_EMBED, z.boolean()],
  [STORAGE_KEYS.EMBEDDINGS.AUTO_EMBED_CHAT, z.boolean()],
  [STORAGE_KEYS.IMAGES.MAX_SIZE_MB, z.number().finite().positive()],
  [STORAGE_KEYS.CHAT.SHOW_SESSION_METRICS, z.boolean()],
  [STORAGE_KEYS.CHAT.MAX_TAB_CONTEXT_CHARS, z.number().int().positive()],
  [STORAGE_KEYS.CHAT.MAX_RAG_CONTEXT_CHARS, z.number().int().positive()],
  [STORAGE_KEYS.CHAT.MAX_TOOL_RESULT_CHARS, z.number().int().positive()],
  [STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE, z.boolean()],
  [STORAGE_KEYS.CHAT.AUTO_REFRESH_TAB_CONTEXT, z.boolean()],
  [STORAGE_KEYS.CHAT.AUTO_SCREENSHOT_ON_VISION, z.boolean()],
  [STORAGE_KEYS.EXPORT.ALLOW_REMOTE_IMAGES, z.boolean()],
  [
    STORAGE_KEYS.TOOLS.FAMILIES,
    z.object({
      enabled: z.boolean(),
      families: z.record(z.string().min(1), z.boolean())
    })
  ]
])
const KnowledgeSettingSchemas = new Map(
  Object.values(KNOWLEDGE_SETTINGS).flatMap((descriptor) =>
    descriptor.parser ? [[descriptor.key, descriptor.parser]] : []
  )
)

const decodeStoredValue = (
  value: unknown
): { decoded: unknown; encoded: boolean } => {
  if (typeof value !== "string") return { decoded: value, encoded: false }
  try {
    return { decoded: JSON.parse(value), encoded: true }
  } catch {
    return { decoded: value, encoded: false }
  }
}

/**
 * The export writes a field that holds `undefined` as a 0 it lists under
 * `$types`. Read as it stands, that 0 made every backup with a knowledge set
 * the user had created fail to restore.
 */
const withoutUndefinedFields = (row: unknown): unknown => {
  const types = (row as { $types?: Record<string, unknown> } | null)?.$types
  if (!types || typeof types !== "object") return row
  const copy = structuredClone(row) as Record<string, unknown>
  for (const [path, type] of Object.entries(types)) {
    if (type !== "undef") continue
    const keys = path.split(".")
    const last = keys.pop() as string
    const owner = keys.reduce<unknown>(
      (value, key) => (value as Record<string, unknown> | undefined)?.[key],
      copy
    )
    if (owner && typeof owner === "object")
      delete (owner as Record<string, unknown>)[last]
  }
  return copy
}

const validateDexieExport = async (
  blob: Blob,
  databaseName: string,
  rowSchemas?: Record<string, z.ZodType>
): Promise<void> => {
  let value: unknown
  try {
    value = JSON.parse(await blob.text())
  } catch {
    throw createAppError(`Invalid ${databaseName} backup`, {
      kind: "validation"
    })
  }
  const parsed = DexieExportSchema.safeParse(value)
  if (!parsed.success || parsed.data.data.databaseName !== databaseName) {
    throw createAppError(`Invalid ${databaseName} backup`, {
      kind: "validation"
    })
  }
  if (!rowSchemas) return
  const counts = new Map(
    parsed.data.data.tables.map((table) => [table.name, table.rowCount])
  )
  for (const table of parsed.data.data.data) {
    if (counts.get(table.tableName) !== table.rows.length)
      throw createAppError(`Incomplete ${databaseName} backup`, {
        kind: "validation"
      })
    counts.delete(table.tableName)
    const rowSchema = rowSchemas[table.tableName]
    if (
      !rowSchema ||
      table.rows.some(
        (row) => !rowSchema.safeParse(withoutUndefinedFields(row)).success
      )
    ) {
      throw createAppError(`Invalid ${databaseName} backup rows`, {
        kind: "validation"
      })
    }
  }
  if (counts.size)
    throw createAppError(`Incomplete ${databaseName} backup`, {
      kind: "validation"
    })
}

/** Returns the version of the database the backup was made from. */
const validateDexieMetadata = async (
  blob: Blob,
  databaseName: string
): Promise<number> => {
  const metadata = await peakImportFile(blob)
  if (metadata.data.databaseName !== databaseName) {
    throw createAppError(`Invalid ${databaseName} backup`, {
      kind: "validation"
    })
  }
  return metadata.data.databaseVersion
}

const validatePortableSetting = (key: string, value: unknown): unknown => {
  const { decoded, encoded } = decodeStoredValue(value)
  const parser =
    getSettingDescriptor(key)?.parser ??
    KnowledgeSettingSchemas.get(key) ??
    PortableSettingSchemas.get(key) ??
    (key === ProviderStorageKey.MODEL_MAPPINGS ||
    key === ProviderStorageKey.MODEL_MAPPINGS_V2
      ? ProviderMappingsSchema
      : LegacySettingSchemas.get(key))
  if (!parser) return value
  const parsed = parser.safeParse(decoded)
  if (!parsed.success) {
    throw createAppError(`Invalid persisted value for backup key ${key}`, {
      kind: "validation"
    })
  }
  return encoded || portableOverflowKeys.has(key)
    ? JSON.stringify(parsed.data)
    : parsed.data
}

/**
 * One restored section's outcome. `error` carries technical detail from an
 * exception; `errorKey` names displayable copy for a state this module
 * recognizes and the user can act on, since backup import runs where there is
 * no `t`.
 */
export type ImportSectionResult = {
  ok: boolean
  error?: string
  errorKey?: string
  /** The backup simply has no such part (older version); nothing failed. */
  skipped?: boolean
}

/**
 * A failed section. An exception's own text rides along when it has one;
 * without any, the result names the shared "unknown error" copy instead of an
 * English literal this module has no `t` to translate.
 */
const sectionFailure = (error: unknown): ImportSectionResult => {
  const message = getErrorMessage(error, "")
  return message
    ? { ok: false, error: message }
    : { ok: false, errorKey: "settings.migration.unknown_error" }
}

export type ImportResult = {
  syncStorage: ImportSectionResult
  localStorage: ImportSectionResult
  database: ImportSectionResult
  dexie: {
    vectorDb: ImportSectionResult
    knowledgeDb: ImportSectionResult
  }
  skippedStorageKeys: string[]
}

const requestLiveSqliteFlush = async (): Promise<void> => {
  try {
    await browser.runtime.sendMessage({ type: MESSAGE_KEYS.APP.FLUSH_SQLITE })
  } catch (error) {
    logger.debug(
      "No live SQLite context responded to flush request",
      "Backup",
      {
        error
      }
    )
  }
}

/**
 * Stops every running answer and holds back new ones. Rows are named by
 * number, so an answer still being written would land on whichever restored
 * message has that number.
 */
const pauseTurns = async (
  paused: boolean,
  rowsReplaced = false
): Promise<void> => {
  try {
    await browser.runtime.sendMessage({
      type: MESSAGE_KEYS.APP.PAUSE_TURNS,
      payload: { paused, rowsReplaced }
    })
  } catch (error) {
    logger.debug("No worker answered the pause request", "Backup", { error })
  }
}

/**
 * Deleting a Dexie database while another context (an open sidepanel) holds a
 * connection can block a clear-before-import transaction. Ask every context —
 * including this one — to close its handles first; the post-import
 * runtime.reload() reopens everything fresh. `importInto` owns the transaction,
 * so a malformed or interrupted import preserves the previous database.
 */
const reopenDexieConnectionsEverywhere = async (): Promise<void> => {
  try {
    await browser.runtime.sendMessage({ type: MESSAGE_KEYS.APP.REOPEN_DEXIE })
  } catch (error) {
    logger.debug("No other context reopened Dexie connections", "Backup", {
      error
    })
  }
  try {
    await vectorDb.open()
    await knowledgeDb.open()
  } catch (error) {
    logger.debug("Reopening local Dexie handles failed", "Backup", { error })
  }
}

const closeDexieConnectionsEverywhere = async (): Promise<void> => {
  try {
    await browser.runtime.sendMessage({ type: MESSAGE_KEYS.APP.CLOSE_DEXIE })
  } catch (error) {
    logger.debug("No other context held Dexie connections", "Backup", {
      error
    })
  }
  try {
    vectorDb.close()
    knowledgeDb.close()
  } catch (error) {
    logger.debug("Closing local Dexie handles failed", "Backup", { error })
  }
}

const preparePortableStorageImport = (
  data: Record<string, unknown>
): {
  settings: Record<string, unknown>
  providerConfigs?: ProviderConfig[]
} => {
  const settings = { ...data }
  let providerConfigValue = settings[ProviderStorageKey.CONFIG]
  delete settings[ProviderStorageKey.CONFIG]
  for (const [key, value] of Object.entries(settings)) {
    settings[key] = validatePortableSetting(key, value)
  }
  if (providerConfigValue === undefined) return { settings }

  /**
   * Backups written from raw chrome.storage reads carry the value in
   * @plasmohq/storage's encoded form: a JSON string, not an array. Accept
   * both so existing user backups import.
   */
  if (typeof providerConfigValue === "string") {
    try {
      providerConfigValue = JSON.parse(providerConfigValue)
    } catch {
      throw createAppError("Invalid provider configuration in backup", {
        kind: "validation"
      })
    }
  }

  try {
    return {
      settings,
      providerConfigs: validateProviderConfigs(providerConfigValue)
    }
  } catch {
    throw createAppError("Invalid provider configuration in backup", {
      kind: "validation"
    })
  }
}

const readBackupManifest = async (zip: JSZip) => {
  const manifestFile = zip.file("manifest.json")
  if (!manifestFile) {
    throw createAppError("Missing manifest.json in backup file", {
      kind: "validation"
    })
  }
  const manifestResult = safeJsonParse(
    await manifestFile.async("string"),
    BackupManifestSchema
  )
  if (!manifestResult.success) {
    throw createAppError("Invalid manifest: failed schema validation", {
      kind: "validation"
    })
  }
  if (!SUPPORTED_BACKUP_MANIFEST_VERSIONS.has(manifestResult.data.version)) {
    throw createAppError(
      `Unsupported backup version: ${manifestResult.data.version}`,
      { kind: "validation" }
    )
  }
  return manifestResult.data
}

const readPortableStorageSection = async (
  zip: JSZip,
  fileName: string,
  allowLegacyKeys: boolean,
  result: ImportSectionResult,
  skippedStorageKeys: string[]
): Promise<Record<string, unknown> | undefined> => {
  try {
    const file = zip.file(fileName)
    if (!file) {
      result.ok = false
      result.errorKey = "settings.migration.import_result.missing_section"
      if (allowLegacyKeys) result.skipped = true
      return undefined
    }
    const parsed = safeJsonParse(
      await file.async("string"),
      StorageObjectSchema
    )
    if (!parsed.success) {
      throw createAppError(`Invalid ${fileName}: expected a JSON object`, {
        kind: "validation"
      })
    }
    const selected = selectPortableStorageData(parsed.data, { allowLegacyKeys })
    skippedStorageKeys.push(...selected.rejectedKeys)
    result.ok = true
    return selected.data
  } catch (error) {
    Object.assign(result, sectionFailure(error))
    return undefined
  }
}

const ABORTED_KEY = "settings.migration.import_result.status.aborted"

type PreparedStorageImport = {
  settings: Record<string, unknown>
  providerConfigs?: ProviderConfig[]
  hasSync: boolean
  hasLocal: boolean
}

type PreparedImport = {
  storage?: PreparedStorageImport
  videoPrompt?: { summary: string | null }
}

/**
 * Mark every section that has not already reported its own problem as
 * aborted, once an earlier validation or write stopped the import.
 */
const abortRemainingSections = (result: ImportResult): void => {
  const settle = (section: ImportSectionResult): ImportSectionResult =>
    section.ok || (!section.error && !section.errorKey)
      ? { ok: false, errorKey: ABORTED_KEY }
      : section
  result.syncStorage = settle(result.syncStorage)
  result.localStorage = settle(result.localStorage)
  result.database = settle(result.database)
  result.dexie.vectorDb = settle(result.dexie.vectorDb)
  result.dexie.knowledgeDb = settle(result.dexie.knowledgeDb)
}

/**
 * Read and validate both settings sections without writing. A settings import
 * replaces omitted keys, so applying only the readable half would silently
 * clear preferences in the damaged section.
 */
const preparePortableStorageSections = async (
  zip: JSZip,
  manifestVersion: number,
  result: ImportResult
): Promise<{ ok: boolean; storage?: PreparedStorageImport }> => {
  const syncData = await readPortableStorageSection(
    zip,
    "sync-storage.json",
    manifestVersion === 1,
    result.syncStorage,
    result.skippedStorageKeys
  )
  const localData = await readPortableStorageSection(
    zip,
    "local-storage.json",
    manifestVersion === 1,
    result.localStorage,
    result.skippedStorageKeys
  )
  if (
    (syncData === undefined &&
      (manifestVersion >= 2 || zip.file("sync-storage.json"))) ||
    (localData === undefined &&
      (manifestVersion >= 2 || zip.file("local-storage.json")))
  ) {
    return { ok: false }
  }
  if (syncData === undefined && localData === undefined) return { ok: true }
  try {
    const { settings, providerConfigs } = preparePortableStorageImport({
      ...localData,
      ...syncData
    })
    return {
      ok: true,
      storage: {
        settings,
        providerConfigs,
        hasSync: syncData !== undefined,
        hasLocal: localData !== undefined
      }
    }
  } catch (error) {
    if (syncData !== undefined) result.syncStorage = sectionFailure(error)
    if (localData !== undefined) result.localStorage = sectionFailure(error)
    return { ok: false }
  }
}

const VIDEO_PROMPT_FILE = "video-notes-prompt.json"

/**
 * The video notes prompt is a device setting kept in IndexedDB, so it is
 * reported with the local settings. Backups made before it existed carry no
 * file and leave the current prompt alone.
 */
const readVideoPromptSection = async (
  zip: JSZip
): Promise<{ summary: string | null } | undefined> => {
  const file = zip.file(VIDEO_PROMPT_FILE)
  if (!file) return undefined
  const { VIDEO_NOTES_PROMPT_MAX } =
    await import("@/lib/storage/video-notes-prompt")
  return z
    .object({ summary: z.string().max(VIDEO_NOTES_PROMPT_MAX).nullable() })
    .parse(JSON.parse(await file.async("string")))
}

const importVideoPromptSection = async (
  prompt: { summary: string | null },
  result: ImportResult
): Promise<void> => {
  try {
    const { resetVideoNotesPrompt, saveVideoNotesPrompt } =
      await import("@/lib/storage/video-notes-prompt")
    await (prompt.summary === null
      ? resetVideoNotesPrompt()
      : saveVideoNotesPrompt(prompt.summary))
  } catch (error) {
    if (result.localStorage.ok || result.localStorage.skipped)
      result.localStorage = sectionFailure(error)
  }
}

/**
 * Validate everything that can be checked up front so a bad settings or
 * prompt section aborts before the chat database is replaced.
 */
const prepareImport = async (
  zip: JSZip,
  manifestVersion: number,
  result: ImportResult
): Promise<PreparedImport | undefined> => {
  const storage = await preparePortableStorageSections(
    zip,
    manifestVersion,
    result
  )
  if (!storage.ok) return undefined
  try {
    return {
      storage: storage.storage,
      videoPrompt: await readVideoPromptSection(zip)
    }
  } catch (error) {
    if (result.localStorage.ok || result.localStorage.skipped)
      result.localStorage = sectionFailure(error)
    return undefined
  }
}

/** Resolves to whether the chat rows were, or may have been, replaced. */
const importSqliteSection = async (
  zip: JSZip,
  result: ImportResult
): Promise<boolean> => {
  try {
    const dbFile = zip.file("database.sqlite")
    if (dbFile) {
      await importDatabaseBytes(await dbFile.async("uint8array"))
      result.database.ok = true
      return true
    }
    result.database = zip.file("chat-db.json")
      ? {
          ok: false,
          errorKey: "settings.migration.import_result.legacy_chat_backup"
        }
      : {
          ok: false,
          errorKey: "settings.migration.import_result.missing_database"
        }
    return false
  } catch (error) {
    result.database = sectionFailure(error)
    /** A reported failure put the old rows back; a lost reply says nothing. */
    return (
      error instanceof PersistenceError &&
      (error.reason === "timeout" || error.reason === "invalid-response")
    )
  }
}

/**
 * The chat database was replaced and message ids may differ, so the vectors
 * and index state kept for the old chats no longer match.
 */
const clearVectorsOfReplacedChats = async (): Promise<void> => {
  await vectorDb.open()
  const { clearChatVectorState } = await import("./app-reset")
  await clearChatVectorState()
}

const importVectorSection = async (
  zip: JSZip,
  result: ImportResult
): Promise<void> => {
  try {
    const file = zip.file("vector-db.json")
    if (!file) {
      result.dexie.vectorDb = {
        ok: false,
        skipped: true,
        errorKey: "settings.migration.import_result.missing_section"
      }
      await clearVectorsOfReplacedChats()
      return
    }
    const blob = await file.async("blob")
    const version = await validateDexieMetadata(blob, "VectorDatabase")
    await vectorDb.open()
    /** Rows of an earlier version restore as they are; what it lacked is redone. */
    const earlier = version < vectorDb.verno
    await importInto(vectorDb, blob, {
      overwriteValues: true,
      clearTablesBeforeImport: true,
      acceptVersionDiff: earlier
    })
    if (earlier) await upgradeRestoredVectors()
    /**
     * The restored rows may be in the earlier vector shape; have the next
     * startup scan for them even if the rewrite had already finished.
     */
    await resetVectorFormatMigration()
    result.dexie.vectorDb.ok = true
  } catch (error) {
    result.dexie.vectorDb = sectionFailure(error)
    await clearVectorsOfReplacedChats().catch((cause) =>
      logger.warn("Old chat vectors could not be cleared", "Backup", { cause })
    )
  }
}

const importKnowledgeSection = async (
  zip: JSZip,
  result: ImportResult
): Promise<void> => {
  try {
    const file = zip.file("knowledge-db.json")
    if (!file) {
      result.dexie.knowledgeDb = {
        ok: false,
        skipped: true,
        errorKey: "settings.migration.import_result.missing_section"
      }
      return
    }
    const blob = await file.async("blob")
    await validateDexieExport(blob, "KnowledgeDatabase", {
      knowledgeSets: KnowledgeSetRecordSchema,
      knowledgeFiles: KnowledgeFileRecordSchema
    })
    await knowledgeDb.open()
    await importInto(knowledgeDb, blob, {
      overwriteValues: true,
      clearTablesBeforeImport: true
    })
    result.dexie.knowledgeDb.ok = true
  } catch (error) {
    result.dexie.knowledgeDb = sectionFailure(error)
  }
}

const importDexieSections = async (
  zip: JSZip,
  result: ImportResult
): Promise<void> => {
  await closeDexieConnectionsEverywhere()
  try {
    await importVectorSection(zip, result)
    await importKnowledgeSection(zip, result)
  } finally {
    await reopenDexieConnectionsEverywhere()
  }
}

export const backupService = {
  exportAll: async () => {
    logger.info("Exporting all user data...", "Backup")
    const zip = new JSZip()

    // Manifest
    logger.info("Exporting manifest...", "Backup")
    const manifest = {
      version: BACKUP_MANIFEST_VERSION,
      timestamp: new Date().toISOString(),
      appVersion: browser.runtime.getManifest().version,
      storagePolicy: "portable-settings-v1",
      credentialsIncluded: false
    }
    zip.file("manifest.json", JSON.stringify(manifest, null, 2))

    // Sync Storage
    logger.info("Exporting sync storage...", "Backup")
    const rawSyncData = await browser.storage.sync.get(null)
    const { data: syncData } = selectPortableStorageData(rawSyncData)
    const rawLocalData = await browser.storage.local.get(null)
    const localValues = { ...rawLocalData }
    for (const key of portableOverflowKeys) {
      const localKey = overflowKey(key)
      if (Object.hasOwn(localValues, localKey)) {
        localValues[key] = localValues[localKey]
        delete syncData[key]
      }
    }
    const { data: localPortableData } = selectPortableStorageData(localValues)
    zip.file("sync-storage.json", JSON.stringify(syncData, null, 2))
    zip.file("local-storage.json", JSON.stringify(localPortableData, null, 2))

    // SQLite Database
    try {
      logger.info("Exporting SQLite database...", "Backup")
      await flushSave()
      await requestLiveSqliteFlush()
      const dbBytes = await exportPersistedDatabaseBytes()
      zip.file("database.sqlite", dbBytes)
      logger.info("SQLite database exported.", "Backup")
    } catch (e) {
      logger.error("SQLite export failed", "Backup", { error: e })
      throw e // Re-throw to see the full stack in the UI
    }

    // Dexie-backed vector/knowledge databases. Chat history is SQLite-only.
    const missing: ("vectorDb" | "knowledgeDb" | "local")[] = []
    try {
      const { readVideoNotesOverride } =
        await import("@/lib/storage/video-notes-prompt")
      zip.file(
        VIDEO_PROMPT_FILE,
        JSON.stringify({ summary: await readVideoNotesOverride() })
      )
    } catch (e) {
      logger.error("Video notes prompt export failed", "Backup", { error: e })
      missing.push("local")
    }
    const dexieDbs = [
      {
        key: "vectorDb",
        name: "Vector DB",
        db: vectorDb,
        file: "vector-db.json"
      },
      {
        key: "knowledgeDb",
        name: "Knowledge DB",
        db: knowledgeDb,
        file: "knowledge-db.json"
      }
    ] as const

    for (const item of dexieDbs) {
      try {
        logger.info(`Exporting ${item.name}...`, "Backup")
        const blob = await exportDB(item.db)
        zip.file(item.file, blob)
        logger.info(`${item.name} exported.`, "Backup")
      } catch (e) {
        logger.error(`${item.name} export failed`, "Backup", { error: e })
        missing.push(item.key)
        zip.file(`${item.file}.error.txt`, `Failed to export ${item.name}`)
      }
    }

    // Generate blob
    return { blob: await zip.generateAsync({ type: "blob" }), missing }
  },

  importAll: async (file: File): Promise<ImportResult> => {
    logger.info("Importing full backup...", "Backup")
    const result: ImportResult = {
      syncStorage: { ok: false },
      localStorage: { ok: false },
      database: { ok: false },
      dexie: { vectorDb: { ok: false }, knowledgeDb: { ok: false } },
      skippedStorageKeys: []
    }
    let rowsReplaced = false
    try {
      const zip = await JSZip.loadAsync(file, { checkCRC32: true })
      const manifest = await readBackupManifest(zip)
      const prepared = await prepareImport(zip, manifest.version, result)
      if (!prepared) {
        abortRemainingSections(result)
        return result
      }
      await pauseTurns(true)
      let settingsFailed = false
      await withModelPreferenceImportLock(async () => {
        rowsReplaced = await importSqliteSection(zip, result)
        const { storage } = prepared
        if (!storage) return
        try {
          await importPortableStorageTransaction(
            storage.settings,
            storage.providerConfigs
          )
        } catch (error) {
          if (storage.hasSync) result.syncStorage = sectionFailure(error)
          if (storage.hasLocal) result.localStorage = sectionFailure(error)
          settingsFailed = true
        }
      })
      if (prepared.videoPrompt && !settingsFailed)
        await importVideoPromptSection(prepared.videoPrompt, result)
      if (result.database.ok) await importDexieSections(zip, result)
      else {
        /** Search data names the chats it was made from; it stays with the chats kept. */
        result.dexie.vectorDb = { ok: false, errorKey: ABORTED_KEY }
        result.dexie.knowledgeDb = { ok: false, errorKey: ABORTED_KEY }
      }
      result.skippedStorageKeys = [...new Set(result.skippedStorageKeys)].sort()
      return result
    } catch (error) {
      const detail = getErrorMessage(error, "")
      throw createAppError(
        `Failed to read backup file${detail ? `: ${detail}` : ""}`,
        {
          kind: "validation",
          messageKey: "settings.migration.read_failed",
          cause: error
        }
      )
    } finally {
      await pauseTurns(false, rowsReplaced)
    }
  }
}
