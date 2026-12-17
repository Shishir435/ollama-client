export type PerSiteRuleMode = "inherit" | "always" | "never"

export interface PerSiteProfile {
  id: string
  name: string
  pattern: string
  enabled: boolean
  tabContext: PerSiteRuleMode
  groundedOnly: PerSiteRuleMode
  localOnly?: boolean
}

export interface PerSiteProfileSettings {
  profiles: PerSiteProfile[]
}

export const DEFAULT_PER_SITE_PROFILE_SETTINGS: PerSiteProfileSettings = {
  profiles: []
}

const RULE_MODES: unknown[] = ["inherit", "always", "never"]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isPerSiteProfile = (value: unknown): value is PerSiteProfile =>
  isRecord(value) &&
  (value.localOnly === undefined || typeof value.localOnly === "boolean") &&
  typeof value.id === "string" &&
  value.id.length > 0 &&
  typeof value.name === "string" &&
  typeof value.pattern === "string" &&
  typeof value.enabled === "boolean" &&
  RULE_MODES.includes(value.tabContext) &&
  RULE_MODES.includes(value.groundedOnly)

const pickProfile = (profile: PerSiteProfile): PerSiteProfile => ({
  id: profile.id,
  name: profile.name,
  pattern: profile.pattern,
  enabled: profile.enabled,
  tabContext: profile.tabContext,
  groundedOnly: profile.groundedOnly,
  ...(profile.localOnly !== undefined && { localOnly: profile.localOnly })
})

/** Invalid profiles are dropped one by one so one bad rule cannot switch off
 * the rest, including local-only rules. */
export const PerSiteProfileSettingsSchema = {
  safeParse: (
    value: unknown
  ): { success: true; data: PerSiteProfileSettings } | { success: false } => {
    if (!isRecord(value) || !Array.isArray(value.profiles)) {
      return { success: false }
    }
    return {
      success: true,
      data: {
        profiles: value.profiles.filter(isPerSiteProfile).map(pickProfile)
      }
    }
  }
}

export const parsePerSiteProfileSettings = (
  value: unknown
): PerSiteProfileSettings => {
  const parsed = PerSiteProfileSettingsSchema.safeParse(value)
  return parsed.success ? parsed.data : DEFAULT_PER_SITE_PROFILE_SETTINGS
}
