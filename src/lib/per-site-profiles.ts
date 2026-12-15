import {
  DEFAULT_PER_SITE_PROFILE_SETTINGS,
  type PerSiteProfile,
  type PerSiteProfileSettings,
  PerSiteProfileSettingsSchema,
  type PerSiteRuleMode,
  parsePerSiteProfileSettings
} from "@/lib/per-site-profile-settings"
import { PER_SITE_PROFILE_SETTING } from "@/lib/storage/per-site-profile-setting"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { profilePatternMatchesUrl } from "@/lib/url-pattern"

export type { PerSiteProfile, PerSiteProfileSettings, PerSiteRuleMode }
export {
  DEFAULT_PER_SITE_PROFILE_SETTINGS,
  profilePatternMatchesUrl,
  PerSiteProfileSettingsSchema,
  parsePerSiteProfileSettings
}

export const getPerSiteProfileSettings =
  async (): Promise<PerSiteProfileSettings> => {
    return readSetting(PER_SITE_PROFILE_SETTING)
  }

export const setPerSiteProfileSettings = async (
  settings: PerSiteProfileSettings
): Promise<void> => {
  await writeSetting(PER_SITE_PROFILE_SETTING, {
    profiles: normalizePerSiteProfiles(settings.profiles)
  })
}

export const createPerSiteProfile = (
  input: Partial<PerSiteProfile> & Pick<PerSiteProfile, "pattern">
): PerSiteProfile => ({
  id:
    input.id ||
    globalThis.crypto?.randomUUID?.() ||
    `profile-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  name: input.name?.trim() || input.pattern.trim(),
  pattern: input.pattern.trim(),
  enabled: input.enabled ?? true,
  tabContext: input.tabContext ?? "inherit",
  groundedOnly: input.groundedOnly ?? "inherit",
  ...(input.localOnly && { localOnly: true })
})

export const normalizePerSiteProfiles = (
  profiles: PerSiteProfile[]
): PerSiteProfile[] =>
  profiles
    .filter((profile) => profile.pattern.trim())
    .map((profile) =>
      createPerSiteProfile({
        ...profile,
        name: profile.name || profile.pattern,
        pattern: profile.pattern
      })
    )

/**
 * The longest matching rule wins for ordinary options, but privacy flags are
 * restrictive: any matching enabled rule that is local-only or never reads
 * the tab applies, so a broader rule cannot be loosened by a narrower one.
 */
export const getMatchingPerSiteProfile = (
  url: string,
  settings: PerSiteProfileSettings
): PerSiteProfile | undefined => {
  const matches = settings.profiles
    .filter(
      (profile) =>
        profile.enabled && profilePatternMatchesUrl(profile.pattern, url)
    )
    .sort((a, b) => b.pattern.length - a.pattern.length)
  const winner = matches[0]
  if (!winner) return undefined

  const localOnly = matches.some((profile) => profile.localOnly)
  const never = matches.some((profile) => profile.tabContext === "never")
  if (
    (!localOnly || winner.localOnly) &&
    (!never || winner.tabContext === "never")
  ) {
    return winner
  }
  return {
    ...winner,
    ...(localOnly && { localOnly: true }),
    ...(never && { tabContext: "never" as const })
  }
}

export const getActivePerSiteProfile = async (
  url: string
): Promise<PerSiteProfile | undefined> => {
  const settings = await getPerSiteProfileSettings()
  return getMatchingPerSiteProfile(url, settings)
}

/**
 * General chat, search and tools can hand off to remote services, so they
 * never read a local-only site. Only Video notes, sent straight to a local
 * model, may.
 */
export const isNeverReadUrl = async (url: string): Promise<boolean> => {
  const profile = await getActivePerSiteProfile(url)
  return profile?.tabContext === "never" || profile?.localOnly === true
}

export const resolveGroundedOnlyModeForUrls = (
  urls: string[],
  profiles: PerSiteProfile[],
  fallback: boolean
): boolean => {
  const modes = urls
    .map((url) => getMatchingPerSiteProfile(url, { profiles }))
    .filter((profile): profile is PerSiteProfile => Boolean(profile))
    .map((profile) => profile.groundedOnly)

  if (modes.includes("always")) return true
  if (modes.includes("never")) return false
  return fallback
}
