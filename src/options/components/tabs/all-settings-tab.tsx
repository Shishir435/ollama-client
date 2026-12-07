import { RotateCcw, Search, Undo2 } from "lucide-react"
import { useDeferredValue, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { PresetPicker } from "@/components/settings"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  getSettingsEntryLevel,
  SETTINGS_REGISTRY,
  SETTINGS_TAB_LABEL_KEYS,
  type SettingsEntry,
  type SettingsTab,
  searchSettings
} from "@/features/settings/settings-registry"
import {
  type ChangedSetting,
  useChangedSettings
} from "@/features/settings/use-changed-settings"
import {
  formatChangedAgo,
  type RecentSettingChange,
  useRecentSettingChanges
} from "@/features/settings/use-recent-setting-changes"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/class-names"
import { humanizeField, SettingValue } from "../setting-value"

type Navigate = (tab: SettingsTab, focusId?: string) => void
type Filter = "everything" | "changed" | "advanced"

/** Pages in the order the sidebar lists them. */
const PAGE_ORDER: SettingsTab[] = [
  "models",
  "browser",
  "knowledge",
  "web",
  "tools",
  "agent",
  "privacy",
  "general",
  "all",
  "help"
]

const HIDDEN_ENTRIES = new Set([
  "browser-built-in",
  "settings-disclosure-level"
])

const ChangedList = ({
  changed,
  emptyKey,
  onReset,
  onOpen
}: {
  changed: ChangedSetting[]
  /** What an empty list means: nothing changed, or nothing matched the search. */
  emptyKey: string
  onReset: (settings: ChangedSetting[]) => void
  onOpen: (entry: SettingsEntry) => void
}) => {
  const { t, i18n } = useTranslation()
  const { toast } = useToast()
  const { recent, undo } = useRecentSettingChanges()
  const latest = new Map(
    recent.map((item) => [
      `${item.change.storageKey}.${item.change.field ?? ""}`,
      item
    ])
  )
  const runUndo = async (item: RecentSettingChange) => {
    const done = await undo(item).catch(() => false)
    if (!done) toast({ description: t("settings.history.undo_stale") })
  }
  if (changed.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-sm text-muted-foreground">
        {t(emptyKey)}
      </p>
    )
  }
  return (
    <>
      <ul className="divide-y divide-border">
        {changed.map((setting) => {
          const label = t(setting.entry.labelKey)
          const name = setting.field
            ? `${label} · ${humanizeField(setting.field)}`
            : label
          const history = latest.get(
            `${setting.storageKey}.${setting.field ?? ""}`
          )
          return (
            <li
              key={`${setting.storageKey}.${setting.field ?? ""}`}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full bg-primary"
              />
              <div className="min-w-0 flex-1 basis-56">
                <button
                  type="button"
                  className="text-left text-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                  onClick={() => onOpen(setting.entry)}>
                  {name}
                </button>
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <SettingValue value={setting.value} />
                  {t("settings.all.default_was")}
                  <SettingValue value={setting.defaultValue} />
                  {history && (
                    <span>
                      ·{" "}
                      {t("settings.history.changed_ago", {
                        ago: formatChangedAgo(history.change.at, i18n.language)
                      })}
                    </span>
                  )}
                </p>
              </div>
              {history &&
                history.change.from !== undefined &&
                history.change.from !== setting.defaultValue && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t("settings.history.undo_named", { name })}
                    onClick={() => void runUndo(history)}>
                    <Undo2 className="icon-sm" />
                    {t("settings.history.undo")}
                  </Button>
                )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("settings.all.reset_named", { name })}
                onClick={() => onReset([setting])}>
                <RotateCcw className="icon-sm" />
                {t("settings.all.reset")}
              </Button>
            </li>
          )
        })}
      </ul>
      <div className="border-t border-border px-4 py-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onReset(changed)}>
          {t("settings.all.reset_all", { count: changed.length })}
        </Button>
      </div>
    </>
  )
}

/**
 * Every setting in one place. The other pages show what most people need;
 * this one hides nothing, finds a setting by the words on screen or its
 * technical name, and lists what the user changed with a way back.
 */
export default function AllSettingsTab({
  navigateTo
}: {
  navigateTo: Navigate
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<Filter>("everything")
  const deferredQuery = useDeferredValue(query)
  const { changed, reset } = useChangedSettings()
  const changedIds = useMemo(
    () => new Set(changed.map((setting) => setting.entry.id)),
    [changed]
  )

  const open = (entry: SettingsEntry) =>
    navigateTo(entry.tab, entry.focusId ?? entry.id)

  const entries = useMemo(() => {
    const base = deferredQuery.trim()
      ? searchSettings(deferredQuery, t)
      : SETTINGS_REGISTRY
    return base.filter(
      (entry) =>
        !HIDDEN_ENTRIES.has(entry.id) &&
        (filter !== "advanced" || getSettingsEntryLevel(entry) !== "basic")
    )
  }, [deferredQuery, filter, t])

  /**
   * The search narrows the changed rows too, so "Reset all" resets only what
   * the user is looking at.
   */
  const searching = deferredQuery.trim() !== ""
  const shownChanged = useMemo(() => {
    if (!searching) return changed
    const matched = new Set(entries.map((entry) => entry.id))
    return changed.filter((setting) => matched.has(setting.entry.id))
  }, [changed, entries, searching])

  /** Firefox's registry has no agent entries, so its group never forms. */
  const groups = PAGE_ORDER.map((tab) => ({
    tab,
    entries: entries.filter((entry) => entry.tab === tab)
  })).filter((group) => group.entries.length > 0)

  const filters: { id: Filter; label: string; count?: number }[] = [
    { id: "everything", label: t("settings.all.filters.everything") },
    {
      id: "changed",
      label: t("settings.all.filters.changed"),
      count: changed.length
    },
    { id: "advanced", label: t("settings.all.filters.advanced") }
  ]

  return (
    <SectionStack>
      <PresetPicker />

      <div className="space-y-3">
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 icon-md -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("settings.all.search_placeholder", {
              count: SETTINGS_REGISTRY.length
            })}
            aria-label={t("settings.all.search_label")}
            className="pl-9"
          />
        </div>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">{t("settings.all.filters.label")}</legend>
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
                filter === item.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-stroke-control bg-card text-muted-foreground hover:bg-state-hover hover:text-foreground"
              )}>
              {item.label}
              {item.count !== undefined && (
                <span className="text-xs opacity-80">{item.count}</span>
              )}
            </button>
          ))}
        </fieldset>
      </div>

      <Card className="gap-0 overflow-hidden p-0">
        {filter === "changed" ? (
          <ChangedList
            changed={shownChanged}
            emptyKey={
              searching && changed.length > 0
                ? "settings.all.no_results"
                : "settings.all.changed_empty"
            }
            onReset={(s) => void reset(s)}
            onOpen={open}
          />
        ) : groups.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {t("settings.all.no_results")}
          </p>
        ) : (
          groups.map((group) => (
            <section
              key={group.tab}
              aria-labelledby={`all-settings-${group.tab}`}
              className="not-first:border-t not-first:border-border">
              <h2
                id={`all-settings-${group.tab}`}
                className="px-4 pt-4 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {t(SETTINGS_TAB_LABEL_KEYS[group.tab])}
              </h2>
              <ul className="divide-y divide-border">
                {group.entries.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => open(entry)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus">
                      <span
                        aria-hidden
                        className={cn(
                          "mt-1.5 size-2 shrink-0 rounded-full",
                          changedIds.has(entry.id)
                            ? "bg-primary"
                            : "bg-transparent"
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {t(entry.labelKey)}
                          {changedIds.has(entry.id) && (
                            <span className="sr-only">
                              {" "}
                              {t("settings.all.changed_marker")}
                            </span>
                          )}
                        </span>
                        {entry.descriptionKey && (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {t(entry.descriptionKey)}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </Card>
    </SectionStack>
  )
}
