import { ArrowRight, History, Undo2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  formatChangedAgo,
  type RecentSettingChange,
  useRecentSettingChanges
} from "@/features/settings/use-recent-setting-changes"
import { useToast } from "@/hooks/use-toast"
import { humanizeField, SettingValue } from "../setting-value"

const VISIBLE = 3

export const changeLabel = (
  t: (key: string) => string,
  { setting }: RecentSettingChange
) => {
  const label = t(setting.entry.labelKey)
  return setting.field ? `${label} · ${humanizeField(setting.field)}` : label
}

/**
 * The last few settings the user changed, each with Undo. The full list of
 * what differs from its default is one link away on All settings.
 */
export const RecentChangesCard = ({
  changedCount,
  onReview
}: {
  changedCount: number | null
  onReview: () => void
}) => {
  const { t, i18n } = useTranslation()
  const { toast } = useToast()
  const { recent, loading, undo } = useRecentSettingChanges()

  const runUndo = async (item: RecentSettingChange) => {
    const done = await undo(item).catch(() => false)
    if (!done) toast({ description: t("settings.history.undo_stale") })
  }

  return (
    <Card
      id="recent-changes"
      tabIndex={-1}
      className="min-w-0 gap-3 p-4 outline-none @lg:p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <History className="icon-md text-muted-foreground" />
        {t("settings.history.title")}
      </h2>
      {recent.length > 0 && (
        <ul className="space-y-3">
          {recent.slice(0, VISIBLE).map((item) => {
            const label = changeLabel(t, item)
            return (
              <li
                key={item.change.id}
                className="flex items-start gap-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium wrap-break-word">{label}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs wrap-anywhere text-muted-foreground">
                    <SettingValue
                      value={item.change.from ?? item.setting.defaultValue}
                    />
                    →
                    <SettingValue value={item.change.to} />
                    <span>
                      · {formatChangedAgo(item.change.at, i18n.language)}
                    </span>
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  aria-label={t("settings.history.undo_named", { name: label })}
                  onClick={() => void runUndo(item)}>
                  <Undo2 className="icon-sm" />
                  {t("settings.history.undo")}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <div className="space-y-1 text-sm text-muted-foreground">
        {!loading && recent.length === 0 && (
          <p>{t("settings.history.empty")}</p>
        )}
        <p>
          {changedCount === null
            ? t("settings.status.checking")
            : changedCount === 0
              ? t("settings.status.changed.none")
              : t("settings.status.changed.some", { count: changedCount })}
        </p>
      </div>
      <div>
        <Button
          type="button"
          variant="link"
          className="h-auto p-0 text-left whitespace-normal text-status-info-text"
          onClick={onReview}>
          {t("settings.status.changed.action")}{" "}
          <ArrowRight className="icon-sm" />
        </Button>
      </div>
    </Card>
  )
}
