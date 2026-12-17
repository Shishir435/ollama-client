import { ChevronRight, Globe } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { Button } from "@/components/ui/button"
import { DataMigrationSettings } from "@/features/knowledge/components/data-migration-settings"
import { PermissionsPanel } from "@/features/permissions/components/permissions-panel"
import { RestoreSessionsLimitSettings } from "@/features/permissions/components/restore-sessions-limit-settings"
import { DataDestinationsCard } from "@/features/privacy/components/data-destinations-card"
import { ExportPrivacySettings } from "@/features/privacy/components/export-privacy-settings"
import { PrivacyDataInventory } from "@/features/privacy/components/privacy-data-inventory"
import type { DestinationKind } from "@/features/privacy/hooks/use-data-destinations"
import type { SettingsTab } from "@/features/settings/settings-registry"
import { useSetting } from "@/hooks/use-setting"
import { parsePerSiteProfileSettings } from "@/lib/per-site-profiles"
import { motionSafeScrollBehavior } from "@/lib/reduced-motion"
import { SETTINGS } from "@/lib/storage/settings"
import { ResetStorage } from "@/options/components/reset-storage"
import { PRIVACY_SECTION_IDS } from "./privacy-section-ids"

const SECTIONS = [
  { id: PRIVACY_SECTION_IDS.access, labelKey: "settings.privacy_tab.access" },
  { id: PRIVACY_SECTION_IDS.backup, labelKey: "settings.privacy_tab.backup" },
  { id: PRIVACY_SECTION_IDS.reset, labelKey: "settings.privacy_tab.reset" }
] as const

const PrivacyGroup = ({
  id,
  title,
  description,
  children
}: {
  id: string
  title: string
  description?: string
  children: React.ReactNode
}) => (
  <section
    id={id}
    tabIndex={-1}
    aria-labelledby={`${id}-heading`}
    className={
      id === PRIVACY_SECTION_IDS.reset
        ? "scroll-mt-4 space-y-4 border-t border-destructive/40 pt-6 outline-none"
        : "scroll-mt-4 space-y-4 outline-none"
    }>
    <div className="space-y-1">
      <h2 id={`${id}-heading`} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
    </div>
    <SectionStack>{children}</SectionStack>
  </section>
)

const DESTINATION_TABS: Record<DestinationKind, SettingsTab> = {
  provider: "models",
  "web-search": "web",
  connector: "tools"
}

type Navigate = (tab: SettingsTab, focusId?: string) => void

function SiteAccess({ navigateTo }: { navigateTo: Navigate }) {
  const { t } = useTranslation()
  const [access, , { isLoading: loadingAccess }] = useSetting(
    SETTINGS.TABS_ACCESS
  )
  const [config, , { isLoading: loadingConfig }] = useSetting(
    SETTINGS.CONTENT_EXTRACTION_CONFIG
  )
  const [profiles, , { isLoading: loadingProfiles }] = useSetting(
    SETTINGS.PER_SITE_PROFILES
  )
  const patterns = new Set([
    ...Object.keys(config.siteOverrides),
    ...parsePerSiteProfileSettings(profiles).profiles.map(
      (profile) => profile.pattern
    )
  ])
  const destinations = [
    {
      id: "browser-tab-access",
      label: t("settings.presets.fields.tab_access"),
      value: loadingAccess
        ? null
        : t(access ? "common.toggle.on" : "common.toggle.off")
    },
    {
      id: "site-overrides",
      label: t("settings.permissions.siteProfiles.title"),
      value: loadingProfiles || loadingConfig ? null : patterns.size
    },
    {
      id: "excluded-urls",
      label: t("model.exclude_urls.title"),
      value: loadingConfig ? null : (config.excludedUrlPatterns?.length ?? 0)
    }
  ]
  return (
    <SettingsCard
      focusId="permissions-host"
      icon={Globe}
      title={t("settings.permissions.host.title")}
      description={t("settings.permissions.host.description")}
      contentClassName="divide-y divide-border">
      {destinations.map(({ id, label, value }) => (
        <Button
          key={id}
          variant="ghost"
          className="h-auto min-h-10 w-full justify-start gap-2 whitespace-normal px-1 text-left text-sm"
          onClick={() => navigateTo("browser", id)}>
          {label}
          <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
            {value}
          </span>
          <ChevronRight className="icon-sm text-muted-foreground" />
        </Button>
      ))}
    </SettingsCard>
  )
}

export default function PrivacySettingsTab({
  navigateTo
}: {
  navigateTo: Navigate
}) {
  const { t } = useTranslation()

  const jumpTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({
      block: "start",
      behavior: motionSafeScrollBehavior()
    })
  }

  return (
    <SectionStack>
      <nav aria-label={t("settings.privacy_tab.index_label")}>
        <ul className="flex flex-wrap gap-2">
          {SECTIONS.map((section) => (
            <li key={section.id}>
              <button
                type="button"
                onClick={() => jumpTo(section.id)}
                className="rounded-control border border-stroke-control bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus">
                {t(section.labelKey)}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <PrivacyGroup
        id={PRIVACY_SECTION_IDS.access}
        title={t("settings.privacy_tab.access")}>
        <DataDestinationsCard
          onManage={(kind) => navigateTo(DESTINATION_TABS[kind])}
        />
        <PrivacyDataInventory />
        <SiteAccess navigateTo={navigateTo} />
        <PermissionsPanel />
        <RestoreSessionsLimitSettings />
      </PrivacyGroup>

      <PrivacyGroup
        id={PRIVACY_SECTION_IDS.backup}
        title={t("settings.privacy_tab.backup")}>
        <DataMigrationSettings />
        <ExportPrivacySettings />
      </PrivacyGroup>

      <PrivacyGroup
        id={PRIVACY_SECTION_IDS.reset}
        title={t("settings.privacy_tab.reset")}
        description={t("settings.privacy_tab.reset_description")}>
        <ResetStorage />
      </PrivacyGroup>
    </SectionStack>
  )
}
