import { z } from "zod"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { plasmoDeviceStorage } from "@/lib/plasmo-global-storage"
import { ProviderConfigSchema } from "@/lib/providers/provider-config-schema"
import {
  persistProviderConfigsUnlocked,
  recoverProviderPersistenceUnlocked,
  recoverProviderResetUnlocked,
  withProviderPersistenceLock
} from "@/lib/providers/provider-secret-store"
import { type ProviderConfig, ProviderStorageKey } from "@/lib/providers/types"
import { getImportResetStorageKeys } from "@/lib/storage/backup-storage-policy"
import { portableSettings } from "@/lib/storage/portable-settings"
import { withSettingWriteLocks } from "@/lib/storage/setting-access"
import {
  assertSyncStorageQuota,
  exceedsSyncItemLimit
} from "@/lib/storage/sync-quota"
import {
  overflowKey,
  portableOverflowKeys,
  withPortableSettingsLock
} from "./portable-overflow"

type BackupImportPhase = "prepared" | "settings-applied" | "committed"

type BackupImportJournal = {
  version: 1
  phase: BackupImportPhase
  previousSync: Record<string, unknown>
  previousLocal?: Record<string, unknown>
  nextProviderConfigs?: ProviderConfig[]
}

const BackupImportJournalSchema = z.object({
  version: z.literal(1),
  phase: z.enum(["prepared", "settings-applied", "committed"]),
  previousSync: z.record(z.string(), z.unknown()),
  previousLocal: z.record(z.string(), z.unknown()).optional(),
  nextProviderConfigs: z.array(ProviderConfigSchema).optional()
})

const ProviderSecretsSchema = z.record(z.string().min(1), z.string())

const getSyncSnapshot = async (): Promise<Record<string, unknown>> =>
  (await browser.storage.sync.get(getImportResetStorageKeys())) as Record<
    string,
    unknown
  >

const getOmittedSyncKeys = (nextSync: Record<string, unknown>): string[] =>
  getImportResetStorageKeys().filter((key) => !Object.hasOwn(nextSync, key))

const replacePortableSyncState = async (
  nextSync: Record<string, unknown>,
  keysToRemove: string[],
  signal?: AbortSignal
): Promise<void> => {
  signal?.throwIfAborted()
  if (keysToRemove.length > 0) {
    await browser.storage.sync.remove(keysToRemove)
  }
  signal?.throwIfAborted()
  if (Object.keys(nextSync).length > 0) {
    await browser.storage.sync.set(nextSync)
  }
}

const localSettingsKeys = [...portableOverflowKeys]
  .filter((key) => key !== ProviderStorageKey.CONFIG)
  .map(overflowKey)

const replaceOverflowState = async (
  values: Record<string, unknown>,
  signal?: AbortSignal
) => {
  signal?.throwIfAborted()
  const selected = Object.fromEntries(
    localSettingsKeys
      .filter((key) => Object.hasOwn(values, key))
      .map((key) => [key, values[key]])
  )
  if (Object.keys(selected).length) await browser.storage.local.set(selected)
  signal?.throwIfAborted()
  const removed = localSettingsKeys.filter(
    (key) => !Object.hasOwn(selected, key)
  )
  if (removed.length) await browser.storage.local.remove(removed)
}

const restorePreviousSyncState = async (
  previousSync: Record<string, unknown>,
  previousLocal: Record<string, unknown> | undefined,
  signal?: AbortSignal
): Promise<void> => {
  signal?.throwIfAborted()
  const keysToRemove = getOmittedSyncKeys(previousSync)
  await assertSyncStorageQuota(previousSync, { removing: keysToRemove })
  await replacePortableSyncState(previousSync, keysToRemove, signal)
  if (previousLocal) await replaceOverflowState(previousLocal, signal)
}

const providerCommitMatches = async (
  nextProviderConfigs: ProviderConfig[],
  signal?: AbortSignal
): Promise<boolean> => {
  signal?.throwIfAborted()
  const [publicConfigs, secrets] = await Promise.all([
    portableSettings.get<unknown>(ProviderStorageKey.CONFIG),
    plasmoDeviceStorage.get<unknown>(STORAGE_KEYS.PROVIDER.SECRETS)
  ])
  signal?.throwIfAborted()
  const parsedPublicConfigs = z
    .array(ProviderConfigSchema)
    .safeParse(publicConfigs)
  const parsedSecrets = ProviderSecretsSchema.safeParse(secrets ?? {})
  if (!parsedPublicConfigs.success || !parsedSecrets.success) return false
  const expectedPublicConfigs = nextProviderConfigs.map(
    ({ apiKey: _apiKey, ...provider }) => provider
  )
  return (
    JSON.stringify(parsedPublicConfigs.data) ===
      JSON.stringify(expectedPublicConfigs) &&
    Object.keys(parsedSecrets.data).length === 0
  )
}

/** Returns true when recovery confirms the import committed. Caller holds the storage locks. */
const recoverBackupImportUnlocked = async (
  signal?: AbortSignal
): Promise<boolean> => {
  signal?.throwIfAborted()
  const storedJournal = await plasmoDeviceStorage.get<unknown>(
    STORAGE_KEYS.BACKUP.IMPORT_JOURNAL
  )
  signal?.throwIfAborted()
  if (storedJournal === undefined || storedJournal === null) return false
  const parsedJournal = BackupImportJournalSchema.safeParse(storedJournal)
  if (!parsedJournal.success) {
    logger.warn("Discarding invalid backup import journal", "Backup")
    await plasmoDeviceStorage.remove(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)
    return false
  }
  const journal: BackupImportJournal = parsedJournal.data

  const canFinalize =
    journal.phase === "committed" ||
    (journal.phase === "settings-applied" &&
      (journal.nextProviderConfigs === undefined ||
        (await providerCommitMatches(journal.nextProviderConfigs, signal))))

  if (!canFinalize) {
    await restorePreviousSyncState(
      journal.previousSync,
      journal.previousLocal,
      signal
    )
  }
  signal?.throwIfAborted()
  await plasmoDeviceStorage.remove(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)
  return canFinalize
}

const withBackupSettingsLocks = <T>(operation: () => Promise<T>) =>
  withSettingWriteLocks(getImportResetStorageKeys(), () =>
    withPortableSettingsLock(operation)
  )

export const recoverBackupImport = async (
  signal?: AbortSignal
): Promise<void> =>
  withProviderPersistenceLock(async () => {
    signal?.throwIfAborted()
    await recoverProviderResetUnlocked(signal)
    signal?.throwIfAborted()
    await recoverProviderPersistenceUnlocked(signal)
    signal?.throwIfAborted()
    await withBackupSettingsLocks(() => recoverBackupImportUnlocked(signal))
  })

export const importPortableStorageTransaction = async (
  data: Record<string, unknown>,
  providerConfigs?: ProviderConfig[]
): Promise<void> =>
  withProviderPersistenceLock(async () => {
    await recoverProviderResetUnlocked()
    await recoverProviderPersistenceUnlocked()
    await withBackupSettingsLocks(async () => {
      await recoverBackupImportUnlocked()

      const keysToRemove = getOmittedSyncKeys(data)
      const nextSync = { ...data }
      const nextLocal: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(data)) {
        if (!portableOverflowKeys.has(key)) continue
        const raw = typeof value === "string" ? value : JSON.stringify(value)
        if (exceedsSyncItemLimit(key, raw)) {
          nextLocal[overflowKey(key)] = raw
          delete nextSync[key]
        } else nextSync[key] = raw
      }
      await assertSyncStorageQuota(nextSync, { removing: keysToRemove })
      const previousLocal =
        (await browser.storage.local.get(localSettingsKeys)) ?? {}
      const previousSync = await getSyncSnapshot()
      const journal: BackupImportJournal = {
        version: 1,
        phase: "prepared",
        previousSync,
        previousLocal,
        ...(providerConfigs === undefined
          ? {}
          : { nextProviderConfigs: providerConfigs })
      }
      await plasmoDeviceStorage.set(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL, journal)

      try {
        await replacePortableSyncState(nextSync, keysToRemove)
        await replaceOverflowState(nextLocal)
        journal.phase = "settings-applied"
        await plasmoDeviceStorage.set(
          STORAGE_KEYS.BACKUP.IMPORT_JOURNAL,
          journal
        )

        if (providerConfigs !== undefined) {
          await persistProviderConfigsUnlocked(providerConfigs)
        }
      } catch (importError) {
        try {
          // The provider write may have committed before its cleanup failed.
          // Settle its journal before deciding the outcome for the other settings.
          if (
            providerConfigs !== undefined &&
            journal.phase === "settings-applied"
          )
            await recoverProviderPersistenceUnlocked()
          if (await recoverBackupImportUnlocked()) return
        } catch (rollbackError) {
          throw new AggregateError(
            [importError, rollbackError],
            "Portable settings import and rollback both failed"
          )
        }
        throw importError
      }

      journal.phase = "committed"
      try {
        await plasmoDeviceStorage.set(
          STORAGE_KEYS.BACKUP.IMPORT_JOURNAL,
          journal
        )
      } catch {
        // settings-applied is recoverable: provider state is either absent from
        // this import or already committed through its own journal.
        return
      }

      await plasmoDeviceStorage
        .remove(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)
        .catch(() => undefined)
    })
  })
