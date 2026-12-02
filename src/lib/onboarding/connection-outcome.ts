/**
 * What a successful connection test means for the user, decided once so the
 * Add Provider dialog, Provider Settings and first-run setup say the same
 * thing about the same result. A failed test is "Can't connect" everywhere;
 * this covers the cases where the server answered.
 */
export type ConnectionOutcomeKind = "ready" | "ready-manual" | "no-models"

export interface ConnectionOutcome {
  kind: ConnectionOutcomeKind
  /** Whether the user can chat right now. */
  ready: boolean
  /** i18n key of the one-line headline. */
  titleKey: string
  /**
   * i18n key of the sentence under it: what was found, or for an empty
   * catalog the next action. Takes `{{count}}`.
   */
  detailKey: string
}

export const CONNECTION_FAILED_TITLE_KEY = "onboarding.outcome.failed_title"

export const describeConnectionOutcome = (input: {
  modelCount: number
  /** Models that can chat; embedding-only catalogs are not ready. Defaults to `modelCount`. */
  chatModelCount?: number
  modelListSupported?: boolean
  isOllama: boolean
}): ConnectionOutcome => {
  if ((input.chatModelCount ?? input.modelCount) > 0) {
    return input.modelListSupported === false
      ? {
          kind: "ready-manual",
          ready: true,
          titleKey: "onboarding.outcome.ready_title",
          detailKey: "onboarding.outcome.ready_manual_detail"
        }
      : {
          kind: "ready",
          ready: true,
          titleKey: "onboarding.outcome.ready_title",
          detailKey: "onboarding.outcome.ready_detail"
        }
  }
  return {
    kind: "no-models",
    ready: false,
    titleKey: "onboarding.outcome.no_models_title",
    detailKey: input.isOllama
      ? "onboarding.outcome.no_models_pull"
      : "onboarding.outcome.no_models_add_ids"
  }
}
