import { ExternalLink, Notebook } from "lucide-react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { cn } from "@/lib/class-names"
import { GUIDES } from "@/lib/constants-ui"
import { buildGenericIssueReportUrl } from "@/lib/error-report"

const guideFocusId = (labelKey: string) =>
  `guide-${labelKey.split(".")[labelKey.split(".").length - 2] ?? "item"}`

export const Guides = () => {
  const { t } = useTranslation()

  return (
    <SectionStack>
      <SettingsCard
        icon={Notebook}
        focusId="guides-card"
        title={t("guides.title")}
        description={t("guides.description")}>
        <div className="grid gap-3">
          {GUIDES.map(
            ({ labelKey, href, descriptionKey, badgeKey, icon: Icon }) => (
              <Card
                key={href}
                data-settings-focus="true"
                data-settings-focus-id={guideFocusId(labelKey)}
                className="group transition-all hover:border-primary/20 hover:shadow-xs">
                <CardContent className="flex items-center justify-between">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="shrink-0 text-muted-foreground transition-colors group-hover:text-primary">
                      <Icon className="icon-md" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex items-center gap-2">
                        <h4 className="truncate text-sm font-medium">
                          {t(labelKey)}
                        </h4>
                        <Badge variant="secondary" className="shrink-0 text-xs">
                          {t(badgeKey)}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t(descriptionKey)}
                      </p>
                    </div>
                  </div>
                  <a
                    href={
                      labelKey === "guides.items.issue.label"
                        ? buildGenericIssueReportUrl()
                        : href
                    }
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t(labelKey)}
                    className={cn(
                      buttonVariants({ variant: "link" }),
                      "flex items-center justify-center"
                    )}>
                    <ExternalLink className="icon-xs" aria-hidden="true" />
                  </a>
                </CardContent>
              </Card>
            )
          )}
        </div>

        <div className="border-t pt-4">
          <div
            data-settings-focus="true"
            data-settings-focus-id="guide-support"
            className="flex flex-col items-center justify-between gap-4 sm:flex-row">
            <div className="text-center sm:text-left">
              <h4 className="mb-1 text-sm font-medium">
                {t("guides.support.title")}
              </h4>
              <p className="text-xs text-muted-foreground">
                {t("guides.support.description")}
              </p>
            </div>
            <div className="shrink-0">
              <a
                href="https://www.producthunt.com/products/ollama-client"
                target="_blank"
                rel="noreferrer"
                className="text-sm font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-focus">
                {t("guides.support.link")}
              </a>
            </div>
          </div>
        </div>
      </SettingsCard>
    </SectionStack>
  )
}
