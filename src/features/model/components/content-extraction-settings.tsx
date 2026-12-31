import { Ellipsis, MessageSquarePlus, Target, Zap } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SELECTION_ACTIONS } from "@/application/selection-actions/actions"
import { FormGrid, SectionStack } from "@/components/layout"
import {
  AdvancedSection,
  CommittedNumberField,
  SettingsCard,
  SettingsSelectField,
  SettingsFormField,
  SettingsSwitch
} from "@/components/settings"
import { SelectItem } from "@/components/ui/select"
import { GroundingModeSettings } from "@/features/context/components/grounding-mode-settings"
import {
  ScrollDepthField,
  ScrollStrategyField,
  TimeoutInputField
} from "@/features/model/components/content-extraction-fields"
import { ExcludedUrls } from "@/features/model/components/exclude-urls"
import { SiteSpecificOverrides } from "@/features/model/components/site-specific-overrides"
import { selectionActionCommand } from "@/features/selection-actions/action-commands"
import { useSetting } from "@/hooks/use-setting"
import { DEFAULT_CONTENT_EXTRACTION_CONFIG } from "@/lib/constants"
import { CONTENT_SCRAPER_OPTIONS } from "@/lib/constants-ui"
import {
  createPerSiteProfile,
  DEFAULT_PER_SITE_PROFILE_SETTINGS,
  type PerSiteProfile,
  parsePerSiteProfileSettings
} from "@/lib/per-site-profiles"
import { SETTINGS } from "@/lib/storage/settings"
import type { ContentExtractionConfig } from "@/types"
import { appliesTo, TIMEOUT_FIELDS } from "./content-extraction-constants"

export interface ContentExtractionSettingsFormProps {
  config: ContentExtractionConfig
  onUpdate: (updates: Partial<ContentExtractionConfig>) => void
  focusId: string | null
}

export const ContentExtractionSettings = ({
  activeFocusId = null
}: {
  activeFocusId?: string | null
}) => {
  const [config, setConfig] = useSetting(SETTINGS.CONTENT_EXTRACTION_CONFIG)
  const [perSiteProfileSettings, setPerSiteProfileSettings] = useSetting(
    SETTINGS.PER_SITE_PROFILES
  )

  if (!config) {
    return null
  }

  const handleUpdate = (updates: Partial<ContentExtractionConfig>) => {
    setConfig((prev) => ({
      ...(prev ?? DEFAULT_CONTENT_EXTRACTION_CONFIG),
      ...updates
    }))
  }

  // Handler for adding site-specific override
  const handleAddSiteOverride = (pattern: string) => {
    setConfig((prev) => {
      const base = prev ?? DEFAULT_CONTENT_EXTRACTION_CONFIG
      return {
        ...base,
        siteOverrides: {
          ...base.siteOverrides,
          [pattern]: {}
        }
      }
    })
    setPerSiteProfileSettings((prev) => {
      const profiles = parsePerSiteProfileSettings(prev).profiles
      if (profiles.some((profile) => profile.pattern === pattern))
        return prev ?? DEFAULT_PER_SITE_PROFILE_SETTINGS
      return {
        profiles: [
          ...profiles,
          createPerSiteProfile({
            pattern,
            name: pattern
          })
        ]
      }
    })
  }

  // Handler for removing site-specific override
  const handleRemoveSiteOverride = (pattern: string) => {
    setConfig((prev) => {
      const base = prev ?? DEFAULT_CONTENT_EXTRACTION_CONFIG
      const { [pattern]: _, ...remaining } = base.siteOverrides
      return { ...base, siteOverrides: remaining }
    })
    setPerSiteProfileSettings((prev) => ({
      profiles: parsePerSiteProfileSettings(prev).profiles.filter(
        (profile) => profile.pattern !== pattern
      )
    }))
  }

  // Handler for updating site-specific override
  const handleUpdateSiteOverride = (
    pattern: string,
    updates: Partial<ContentExtractionConfig>
  ) => {
    setConfig((prev) => {
      const base = prev ?? DEFAULT_CONTENT_EXTRACTION_CONFIG
      return {
        ...base,
        siteOverrides: {
          ...base.siteOverrides,
          [pattern]: {
            ...base.siteOverrides[pattern],
            ...updates
          }
        }
      }
    })
  }

  const handleUpdateSiteProfile = (
    pattern: string,
    updates: Partial<
      Pick<
        PerSiteProfile,
        "tabContext" | "groundedOnly" | "enabled" | "localOnly"
      >
    >
  ) => {
    setPerSiteProfileSettings((prev) => {
      const profiles = parsePerSiteProfileSettings(prev).profiles
      const existing = profiles.find((profile) => profile.pattern === pattern)
      const nextProfile = existing
        ? { ...existing, ...updates }
        : createPerSiteProfile({
            pattern,
            name: pattern,
            ...updates
          })
      return {
        profiles: existing
          ? profiles.map((profile) =>
              profile.pattern === pattern ? nextProfile : profile
            )
          : [...profiles, nextProfile]
      }
    })
  }

  // Handler for adding excluded URL pattern
  const handleAddExcludedUrl = (pattern: string) => {
    setConfig((prev) => {
      const base = prev ?? DEFAULT_CONTENT_EXTRACTION_CONFIG
      return {
        ...base,
        excludedUrlPatterns: [...(base.excludedUrlPatterns || []), pattern]
      }
    })
  }

  // Handler for removing excluded URL pattern
  const handleRemoveExcludedUrl = (pattern: string) => {
    setConfig((prev) => {
      const base = prev ?? DEFAULT_CONTENT_EXTRACTION_CONFIG
      return {
        ...base,
        excludedUrlPatterns: (base.excludedUrlPatterns || []).filter(
          (p) => p !== pattern
        )
      }
    })
  }

  return (
    <SectionStack>
      <ContentExtractionSettingsForm
        config={config}
        onUpdate={handleUpdate}
        focusId={activeFocusId}
      />

      <SiteSpecificOverrides
        config={config}
        perSiteProfiles={
          parsePerSiteProfileSettings(perSiteProfileSettings).profiles
        }
        onAddSiteOverride={handleAddSiteOverride}
        onRemoveSiteOverride={handleRemoveSiteOverride}
        onUpdateSiteOverride={handleUpdateSiteOverride}
        onUpdateSiteProfile={handleUpdateSiteProfile}
      />

      <ExcludedUrls
        patterns={config.excludedUrlPatterns || []}
        onAdd={handleAddExcludedUrl}
        onRemove={handleRemoveExcludedUrl}
      />
    </SectionStack>
  )
}

const AutoScreenshotSettings = () => {
  const { t } = useTranslation()
  const [autoScreenshotOnVision, setAutoScreenshotOnVision] = useSetting(
    SETTINGS.AUTO_SCREENSHOT_ON_VISION
  )

  return (
    <SettingsSwitch
      id="auto-screenshot-on-vision"
      label={t("chat.input.auto_screenshot")}
      checked={autoScreenshotOnVision}
      onCheckedChange={setAutoScreenshotOnVision}
    />
  )
}

const ContentExtractionSettingsForm = ({
  config,
  onUpdate,
  focusId
}: ContentExtractionSettingsFormProps) => {
  const openTimeouts = TIMEOUT_FIELDS.some(({ id }) => id === focusId)
  const timeoutFields = TIMEOUT_FIELDS.filter(({ id }) =>
    appliesTo(config.scrollStrategy, id, focusId)
  )
  const { t } = useTranslation()

  const [access, setAccess] = useSetting(SETTINGS.TABS_ACCESS)
  const enabledIds =
    config.selectionActionsEnabledIds ??
    DEFAULT_CONTENT_EXTRACTION_CONFIG.selectionActionsEnabledIds
  const quickActions = SELECTION_ACTIONS.filter((action) =>
    enabledIds.includes(action.id)
  )
    .map((action) => selectionActionCommand(action.id))
    .filter((action) => action.placement === "quick")

  return (
    <>
      <SettingsCard
        title={t("settings.status.checks.pages")}
        contentClassName="divide-y divide-border">
        <SettingsSwitch
          id="browser-tab-access"
          label={t("settings.presets.fields.tab_access")}
          description={t("settings.content_extraction.access_note")}
          checked={access}
          onCheckedChange={setAccess}
        />
        <GroundingModeSettings />
        <AdvancedSection
          title={t("settings.content_extraction.title")}
          className="pt-3"
          forceOpen={openTimeouts}>
          <SettingsSwitch
            id="content-extraction-enabled"
            label={t("settings.content_extraction.enable.label")}
            description={t("settings.content_extraction.enable.description")}
            checked={config.enabled}
            onCheckedChange={(enabled) => onUpdate({ enabled })}
          />
          <AutoScreenshotSettings />
          <SettingsSelectField
            id="content-scraper"
            focusId="content-scraper"
            label={t("settings.content_extraction.scraper.label")}
            value={config.contentScraper}
            onValueChange={(value) => {
              const contentScraper = CONTENT_SCRAPER_OPTIONS.find(
                (option) => option === value
              )
              if (contentScraper) onUpdate({ contentScraper })
            }}
            description={t(
              `settings.content_extraction.scraper.${config.contentScraper}.detail`
            )}>
            {CONTENT_SCRAPER_OPTIONS.map((value) => (
              <SelectItem value={value} key={value}>
                {t(`settings.content_extraction.scraper.${value}.label`)}
              </SelectItem>
            ))}
          </SettingsSelectField>
          <ScrollStrategyField
            value={config.scrollStrategy}
            onValueChange={(value) => onUpdate({ scrollStrategy: value })}
            focusId="scroll-strategy"
            label={
              <>
                <Target className="icon-md" />
                {t("settings.content_extraction.scroll_strategy.label")}
              </>
            }
            description={t(
              `settings.content_extraction.scroll_strategy.${config.scrollStrategy}`
            )}
          />

          {appliesTo(config.scrollStrategy, "scroll-depth", focusId) && (
            <ScrollDepthField
              depth={config.scrollDepth}
              onValueChange={(value) => onUpdate({ scrollDepth: value })}
              focusId="scroll-depth"
              label={
                <>
                  <Zap className="icon-md" />
                  {t("settings.content_extraction.scroll_depth.label")}
                </>
              }
              description={t(
                "settings.content_extraction.scroll_depth.description"
              )}
            />
          )}

          <AdvancedSection
            title={t("settings.content_extraction.timeout.section_title")}
            forceOpen={openTimeouts}
            summary={timeoutFields
              .map(
                (field) =>
                  `${t(`settings.content_extraction.timeout.${field.id.replace(/-/g, "_")}`)}: ${config[field.name]} ms`
              )
              .join(" · ")}>
            <FormGrid>
              {timeoutFields.map((field) => (
                <TimeoutInputField
                  key={field.id}
                  field={field}
                  value={config[field.name]}
                  onValueChange={(value) => onUpdate({ [field.name]: value })}
                  focusId={field.id}
                  label={t(
                    `settings.content_extraction.timeout.${field.id.replace(/-/g, "_")}`
                  )}
                  inputClassName="text-center"
                />
              ))}
            </FormGrid>
          </AdvancedSection>
        </AdvancedSection>
      </SettingsCard>
      <SettingsCard
        title={t("selection_button.panel.toolbar_label")}
        contentClassName="space-y-3">
        <SettingsSwitch
          id="selection-actions-enabled"
          label={t("settings.content_extraction.selection_actions.label")}
          description={t(
            "settings.content_extraction.selection_actions.description"
          )}
          checked={config.selectionActionsEnabled}
          onCheckedChange={(checked) =>
            onUpdate({
              selectionActionsEnabled: checked,
              showSelectionButton: checked
            })
          }
        />

        {config.selectionActionsEnabled && (
          <figure className="flex flex-col items-center gap-3 rounded-panel border bg-surface-sunken p-4">
            <div className="flex flex-wrap items-center justify-center gap-3 rounded-panel border bg-popover px-3 py-2 text-xs shadow-sm">
              {quickActions.map(({ id, icon: Icon, shortLabelKey }) => (
                <span className="inline-flex items-center gap-1" key={id}>
                  <Icon className="icon-sm" aria-hidden />
                  {t(shortLabelKey)}
                </span>
              ))}
              <Ellipsis className="icon-md" aria-hidden />
              <span className="inline-flex items-center gap-1">
                <MessageSquarePlus className="icon-sm" aria-hidden />
                {t("selection_button.panel.add_to_chat")}
              </span>
            </div>
            <figcaption className="text-sm">
              <mark className="rounded-sm bg-tint-info px-1 text-foreground">
                {t("chat.selection_context.label")}
              </mark>
            </figcaption>
          </figure>
        )}
        <AdvancedSection
          title={t("settings.content_extraction.selection_actions_list.label")}>
          <SettingsFormField
            focusId="selection-actions-min-chars"
            htmlFor="selection-actions-min-chars-input"
            label={t(
              "settings.content_extraction.selection_actions_min_chars.label"
            )}
            description={t(
              "settings.content_extraction.selection_actions_min_chars.description"
            )}>
            <CommittedNumberField
              id="selection-actions-min-chars-input"
              min={1}
              max={500}
              value={
                config.selectionActionsMinChars ??
                DEFAULT_CONTENT_EXTRACTION_CONFIG.selectionActionsMinChars
              }
              onCommit={(value) =>
                onUpdate({ selectionActionsMinChars: value })
              }
            />
          </SettingsFormField>

          <fieldset data-settings-focus-id="selection-actions-list">
            <legend className="mb-2 text-sm text-muted-foreground">
              {t(
                "settings.content_extraction.selection_actions_list.description"
              )}
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SELECTION_ACTIONS.map((action) => {
                const checked = enabledIds.includes(action.id)
                return (
                  <label
                    key={action.id}
                    className="flex items-center gap-2 rounded-control border border-stroke-control px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...new Set([...enabledIds, action.id])]
                          : enabledIds.filter((id) => id !== action.id)
                        onUpdate({
                          selectionActionsEnabledIds:
                            next.length > 0 ? next : [SELECTION_ACTIONS[0].id]
                        })
                      }}
                    />
                    <span>
                      {t(`selection_button.actions.${action.id}.label`)}
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>
        </AdvancedSection>
      </SettingsCard>
    </>
  )
}
