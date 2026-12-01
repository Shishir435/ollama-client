import { z } from "zod"
import { STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { defineSetting } from "@/lib/storage/setting-descriptor"
import { withStorageWriteLock } from "@/lib/storage/storage-write-lock"
import type { SelectedModelRef } from "@/types/model"

export const OnboardingStageSchema = z.enum([
  "privacy",
  "provider-choice",
  "provider-connection",
  "model-choice",
  "test-chat",
  "complete"
])

export type OnboardingStage = z.infer<typeof OnboardingStageSchema>

export const OnboardingStateSchema = z
  .object({
    version: z.literal(2),
    stage: OnboardingStageSchema,
    providerId: z.string().min(1).max(200).optional(),
    modelRef: z
      .object({
        providerId: z.string().min(1).max(200),
        modelId: z.string().min(1).max(500)
      })
      .strict()
      .optional(),
    testSessionId: z.string().uuid().optional(),
    completedAt: z.number().int().nonnegative().optional(),
    skippedAt: z.number().int().nonnegative().optional()
  })
  .strict()

export type OnboardingState = z.infer<typeof OnboardingStateSchema>

export const INITIAL_ONBOARDING_STATE: OnboardingState = {
  version: 2,
  stage: "privacy"
}

export const ONBOARDING_STATE_SETTING = defineSetting<
  OnboardingState | undefined
>(STORAGE_KEYS.ONBOARDING.STATE, {
  defaultValue: undefined,
  parser: OnboardingStateSchema
})
const LEGACY_ONBOARDING_SEEN_SETTING = defineSetting<boolean>(
  STORAGE_KEYS.ONBOARDING_PERMISSIONS_SEEN
)

const ONBOARDING_LOCK = "onboarding-state-v2-write"

const readStoredState = async (): Promise<OnboardingState | undefined> => {
  return readSetting(ONBOARDING_STATE_SETTING)
}

/**
 * Read resumable onboarding state. Profiles that completed the legacy intro
 * are treated as complete so an upgrade never forces established users back
 * through first-run setup.
 */
const readOrMigrateOnboardingState = async (): Promise<OnboardingState> => {
  const current = await readStoredState()
  if (current) return current

  const legacySeen = await readSetting(LEGACY_ONBOARDING_SEEN_SETTING)
  const migrated: OnboardingState = legacySeen
    ? { version: 2, stage: "complete", completedAt: Date.now() }
    : INITIAL_ONBOARDING_STATE
  await writeSetting(ONBOARDING_STATE_SETTING, migrated)
  return migrated
}

export const getOnboardingState = () =>
  withStorageWriteLock(ONBOARDING_LOCK, readOrMigrateOnboardingState)

export const updateOnboardingState = async (
  update: Partial<Omit<OnboardingState, "version">>
): Promise<OnboardingState> =>
  withStorageWriteLock(ONBOARDING_LOCK, async () => {
    const current = await readOrMigrateOnboardingState()
    if (current.stage === "complete") return current
    const next = OnboardingStateSchema.parse({
      ...current,
      ...update,
      version: 2
    })
    await writeSetting(ONBOARDING_STATE_SETTING, next)
    return next
  })

export const selectOnboardingProvider = (providerId: string) =>
  updateOnboardingState({
    stage: "provider-connection",
    providerId,
    modelRef: undefined
  })

export const selectOnboardingModel = (modelRef: SelectedModelRef) =>
  updateOnboardingState({
    stage: "test-chat",
    providerId: modelRef.providerId,
    modelRef,
    testSessionId: undefined
  })

/** Called only after a final assistant message has been durably written. */
export const completeOnboardingAfterFirstResponse = async (
  sessionId: string | null
): Promise<boolean> =>
  withStorageWriteLock(ONBOARDING_LOCK, async () => {
    const current = await readOrMigrateOnboardingState()
    if (
      current.stage !== "test-chat" ||
      !sessionId ||
      current.testSessionId !== sessionId
    ) {
      return false
    }
    await writeSetting(ONBOARDING_STATE_SETTING, {
      ...current,
      stage: "complete",
      completedAt: Date.now()
    } satisfies OnboardingState)
    return true
  })

export const skipOnboarding = () =>
  updateOnboardingState({ stage: "complete", skippedAt: Date.now() })

/**
 * Reopen guided setup after it was skipped, at the provider choice: the
 * privacy screen was already read, and the user is back because something
 * did not work. A run still in progress is left where it is.
 */
export const resumeOnboarding = (): Promise<OnboardingState> =>
  withStorageWriteLock(ONBOARDING_LOCK, async () => {
    const current = await readOrMigrateOnboardingState()
    if (current.stage !== "complete") return current
    const next: OnboardingState = { version: 2, stage: "provider-choice" }
    await writeSetting(ONBOARDING_STATE_SETTING, next)
    return next
  })

/**
 * Call `onChange` when another page changes the onboarding state, such as the
 * options page resuming a skipped setup. Returns the unsubscribe.
 */
export const watchOnboardingState = (onChange: () => void): (() => void) => {
  const storage = getPlasmoStorageForKey(STORAGE_KEYS.ONBOARDING.STATE)
  const watch = { [STORAGE_KEYS.ONBOARDING.STATE]: onChange }
  storage.watch(watch)
  return () => storage.unwatch(watch)
}
