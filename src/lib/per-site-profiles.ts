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

export const getMatchingPerSiteProfile = (
  url: string,
  settings: PerSiteProfileSettings
): PerSiteProfile | undefined => {
  return settings.profiles
    .filter(
      (profile) =>
        profile.enabled && profilePatternMatchesUrl(profile.pattern, url)
    )
    .sort((a, b) => b.pattern.length - a.pattern.length)[0]
}

export const getActivePerSiteProfile = async (
  url: string
): Promise<PerSiteProfile | undefined> => {
  const settings = await getPerSiteProfileSettings()
  return getMatchingPerSiteProfile(url, settings)
}

/** General chat, search and tools can hand off to remote services. Only the
 * isolated local reader in temporary chat may attach a local-only site. */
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
