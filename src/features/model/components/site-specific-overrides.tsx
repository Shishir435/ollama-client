import { ChevronRight, Globe, Plus, Trash2 } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { FormGrid } from "@/components/layout"
import {
  AdvancedSection,
  SettingsCard,
  SettingsSelectField,
  SettingsSwitch
} from "@/components/settings"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { SelectItem } from "@/components/ui/select"
import {
  ScrollDepthField,
  ScrollStrategyField,
  TimeoutInputField
} from "@/features/model/components/content-extraction-fields"
import type { PerSiteProfile } from "@/lib/per-site-profiles"
import { validateExclusionPattern } from "@/lib/url-exclusion-pattern"
import { compileSafePattern } from "@/lib/url-pattern"
import type { ContentExtractionConfig } from "@/types"
import { appliesTo, TIMEOUT_FIELDS } from "./content-extraction-constants"

export interface SiteSpecificOverridesProps {
  config: ContentExtractionConfig
  perSiteProfiles: PerSiteProfile[]
  onAddSiteOverride: (pattern: string) => void
  onRemoveSiteOverride: (pattern: string) => void
  onUpdateSiteOverride: (
    pattern: string,
    updates: Partial<ContentExtractionConfig>
  ) => void
  onUpdateSiteProfile: (
    pattern: string,
    updates: Partial<
      Pick<
        PerSiteProfile,
        "tabContext" | "groundedOnly" | "enabled" | "localOnly"
      >
    >
  ) => void
}

export const SiteSpecificOverrides = ({
  config,
  perSiteProfiles,
  onAddSiteOverride,
  onRemoveSiteOverride,
  onUpdateSiteOverride,
  onUpdateSiteProfile
}: SiteSpecificOverridesProps) => {
  const { t } = useTranslation()
  const [newSitePattern, setNewSitePattern] = useState("")
  const [sitePatternError, setSitePatternError] = useState("")
  const [selected, setSelected] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const profiles = new Map(
    perSiteProfiles.map((profile) => [profile.pattern, profile])
  )
  const patterns = [
    ...new Set([...Object.keys(config.siteOverrides), ...profiles.keys()])
  ]
  const visible = patterns.filter((pattern) =>
    pattern.toLowerCase().includes(query.toLowerCase().trim())
  )
  const pattern = selected && patterns.includes(selected) ? selected : null
  const profile = pattern ? profiles.get(pattern) : undefined
  const override = pattern ? (config.siteOverrides[pattern] ?? {}) : {}
  const strategy = override.scrollStrategy ?? config.scrollStrategy

  const add = () => {
    const next = newSitePattern.trim()
    if (patterns.includes(next)) {
      setSitePatternError(t("model.site_overrides.pattern_exists_error"))
      return
    }
    // Wildcards and URL paths are valid profile patterns, as are guarded regexes.
    if (
      validateExclusionPattern(next) ||
      !compileSafePattern(next.replace(/^\*\./, ".*\\."))
    ) {
      setSitePatternError(t("model.site_overrides.pattern_invalid_error"))
      return
    }
    onAddSiteOverride(next)
    setQuery("")
    setNewSitePattern("")
    setSitePatternError("")
    setSelected(next)
  }

  const ruleSummary = (rule?: PerSiteProfile) => {
    if (!rule) return t("settings.content_extraction.title")
    if (!rule.enabled) return t("common.toggle.off")
    const fields = (["tabContext", "groundedOnly"] as const)
      .filter((key) => rule[key] !== "inherit")
      .map((key) =>
        [
          t(`settings.permissions.siteProfiles.fields.${key}`),
          t(`settings.permissions.siteProfiles.modes.${rule[key]}`)
        ].join(" · ")
      )
    if (rule.localOnly) fields.push(t("smart.localOnly"))
    return (
      fields.join(" / ") || t("settings.permissions.siteProfiles.modes.inherit")
    )
  }

  const ruleField = (key: "tabContext" | "groundedOnly") => (
    <SettingsSelectField
      id={`rule-${key}`}
      disabled={profile?.enabled === false}
      label={t(`settings.permissions.siteProfiles.fields.${key}`)}
      value={profile?.[key] ?? "inherit"}
      onValueChange={(mode) => {
        if (
          pattern &&
          (mode === "inherit" || mode === "always" || mode === "never")
        ) {
          onUpdateSiteProfile(pattern, { [key]: mode })
        }
      }}>
      {(["inherit", "always", "never"] as const).map((mode) => (
        <SelectItem key={mode} value={mode}>
          {t(`settings.permissions.siteProfiles.modes.${mode}`)}
        </SelectItem>
      ))}
    </SettingsSelectField>
  )

  return (
    <SettingsCard
      focusId="site-overrides"
      title={t("settings.permissions.siteProfiles.title")}
      description={t("settings.permissions.siteProfiles.description")}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
        className="flex items-center gap-2">
        <Input
          id="site-pattern"
          aria-label={t("model.site_overrides.add_pattern_label")}
          value={newSitePattern}
          onChange={(e) => {
            setNewSitePattern(e.target.value)
            setSitePatternError("")
          }}
          placeholder={t("model.site_overrides.pattern_placeholder")}
          aria-invalid={!!sitePatternError}
          aria-describedby={sitePatternError ? "pattern-error" : undefined}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!newSitePattern.trim()}>
          <Plus className="icon-sm" />
          {t("model.site_overrides.add_button")}
        </Button>
      </form>
      {sitePatternError && (
        <p id="pattern-error" role="alert" className="text-xs text-destructive">
          {sitePatternError}
        </p>
      )}
      {(patterns.length > 5 || query) && (
        <Input
          type="search"
          value={query}
          placeholder={t("model.site_overrides.search_placeholder")}
          aria-label={t("model.site_overrides.search_placeholder")}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <ul className="divide-y divide-border">
        {visible.map((site) => {
          const rule = profiles.get(site)
          return (
            <li key={site} className="flex items-center gap-2">
              <button
                type="button"
                className="flex flex-1 min-w-0 flex-wrap items-center gap-2 py-3 text-sm text-left rounded-control hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-focus"
                onClick={() => setSelected(site)}>
                <Globe
                  className="icon-md shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <span className="flex-1 wrap-anywhere">{site}</span>
                <span className="text-xs text-muted-foreground">
                  {ruleSummary(rule)}
                </span>
                <ChevronRight className="icon-sm shrink-0" aria-hidden />
              </button>
              <TooltipActionButton
                icon={Trash2}
                iconClassName="icon-sm"
                size="icon"
                variant="ghost"
                label={t("model.site_overrides.remove_site", { pattern: site })}
                onClick={() => setRemoving(site)}
              />
            </li>
          )
        })}
      </ul>
      {!visible.length && (
        <p className="text-sm text-muted-foreground">
          {t(
            patterns.length
              ? "model.site_overrides.no_sites_found"
              : "settings.permissions.siteProfiles.empty"
          )}
        </p>
      )}
      <ConfirmActionDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title={t("settings.permissions.siteProfiles.actions.delete")}
        description={t("model.site_overrides.remove_site", {
          pattern: removing
        })}
        confirmLabel={t("settings.permissions.siteProfiles.actions.delete")}
        destructive
        onConfirm={() => {
          if (removing) onRemoveSiteOverride(removing)
          setRemoving(null)
        }}
      />
      <Dialog
        open={!!pattern}
        onOpenChange={(open) => {
          if (!open) setSelected(null)
        }}>
        {pattern && (
          <DialogContent className="sm:max-w-xl max-h-[85dvh] overflow-y-auto">
            <DialogTitle className="pr-8 wrap-anywhere">{pattern}</DialogTitle>
            <DialogDescription>
              {t("settings.content_extraction.auto_note")}
            </DialogDescription>
            <SettingsSwitch
              id="profile-enabled"
              label={t("settings.permissions.siteProfiles.fields.enabled")}
              checked={profile?.enabled ?? true}
              onCheckedChange={(enabled) =>
                onUpdateSiteProfile(pattern, { enabled })
              }
            />
            <SettingsSwitch
              id="profile-local-only"
              label={t("smart.localOnly")}
              description={t("smart.localHint")}
              checked={profile?.localOnly ?? false}
              disabled={profile?.enabled === false}
              onCheckedChange={(localOnly) =>
                onUpdateSiteProfile(pattern, { localOnly })
              }
            />
            <FormGrid>
              {ruleField("tabContext")}
              {ruleField("groundedOnly")}
            </FormGrid>
            <AdvancedSection title={t("settings.content_extraction.title")}>
              <FormGrid>
                <ScrollStrategyField
                  compact
                  id="site-strategy"
                  value={strategy}
                  onValueChange={(scrollStrategy) =>
                    onUpdateSiteOverride(pattern, { scrollStrategy })
                  }
                  label={t("model.site_overrides.scroll_strategy_label")}
                />
                {appliesTo(strategy, "scroll-depth") && (
                  <ScrollDepthField
                    depth={override.scrollDepth ?? config.scrollDepth}
                    onValueChange={(scrollDepth) =>
                      onUpdateSiteOverride(pattern, { scrollDepth })
                    }
                    label={t("model.site_overrides.scroll_depth_label")}
                  />
                )}
                {TIMEOUT_FIELDS.filter(({ id }) => appliesTo(strategy, id)).map(
                  (field) => (
                    <TimeoutInputField
                      key={field.id}
                      id={`site-${field.id}`}
                      field={field}
                      value={override[field.name] ?? config[field.name]}
                      onValueChange={(value) =>
                        onUpdateSiteOverride(pattern, { [field.name]: value })
                      }
                      label={t(
                        `settings.content_extraction.timeout.${field.id.replace(/-/g, "_")}`
                      )}
                    />
                  )
                )}
              </FormGrid>
            </AdvancedSection>
          </DialogContent>
        )}
      </Dialog>
    </SettingsCard>
  )
}
