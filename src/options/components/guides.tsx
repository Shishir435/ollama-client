import { ExternalLink, Heart } from "lucide-react"
import { useTranslation } from "react-i18next"
import { GUIDES } from "@/lib/constants-ui"
import { buildGenericIssueReportUrl } from "@/lib/error-report"

const linkClass =
  "flex items-center gap-3 rounded-control py-3 text-sm text-foreground hover:text-status-info-text outline-none focus-visible:ring-2 focus-visible:ring-focus"

const groups = {
  setup: ["setup", "library"],
  support: ["faq", "issue"],
  project: ["github"]
} as const

export const Guides = ({ group }: { group?: keyof typeof groups }) => {
  const { t } = useTranslation()
  return (
    <div className="divide-y divide-border">
      {GUIDES.map(({ labelKey, href, descriptionKey, icon: Icon }) => {
        const id = labelKey.split(".").at(-2)
        if (group && !groups[group].some((key) => key === id)) return null
        return (
          <a
            key={labelKey}
            data-settings-focus="true"
            data-settings-focus-id={`guide-${id}`}
            className={linkClass}
            href={id === "issue" ? buildGenericIssueReportUrl() : href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t(labelKey)}
            aria-describedby={`guide-${id}-description`}>
            <Icon
              className="icon-md shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{t(labelKey)}</span>
              <span
                id={`guide-${id}-description`}
                className="block text-xs text-muted-foreground">
                {t(descriptionKey)}
              </span>
            </span>
            <ExternalLink className="icon-sm shrink-0" aria-hidden />
          </a>
        )
      })}
      {(!group || group === "project") && (
        <a
          data-settings-focus="true"
          data-settings-focus-id="guide-support"
          href="https://www.producthunt.com/products/ollama-client"
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}>
          <Heart className="icon-md text-muted-foreground" aria-hidden />
          <span className="flex-1 font-medium">{t("guides.support.link")}</span>
          <ExternalLink className="icon-sm" aria-hidden />
        </a>
      )}
    </div>
  )
}
