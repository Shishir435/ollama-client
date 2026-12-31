import { Globe, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { useSetting } from "@/hooks/use-setting"
import { SETTINGS } from "@/lib/storage/settings"
import { useWebSearchConfig } from "../stores/web-search-config-store"
import { WebSearchSetup } from "./web-search-setup"

/**
 * Offers another search provider after the current one answered with something
 * else or refused. Dismissing it is final for that provider.
 */
const WebSearchProviderNotice = () => {
  const { t } = useTranslation()
  const { config } = useWebSearchConfig()
  const [hint, setHint] = useSetting(SETTINGS.WEB_SEARCH_PROVIDER_HINT)
  if (!hint || hint.answered || hint.provider !== config.provider) return null

  return (
    <output className="mx-2 block rounded-panel border border-stroke-control bg-surface-sunken p-3">
      <div className="flex items-start gap-2.5">
        <Globe className="icon-sm mt-0.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">
            {t("chat.web_search_setup.notice_title", {
              provider: t(`settings.web_search.providers.${hint.provider}`)
            })}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              hint.provider === "tavily"
                ? "chat.web_search_setup.notice_description_tavily"
                : "chat.web_search_setup.notice_description"
            )}
          </p>
          <div className="mt-2">
            <WebSearchSetup>
              {(open) => (
                <Button size="sm" variant="outline" onClick={open}>
                  {t("chat.web_search_setup.change")}
                </Button>
              )}
            </WebSearchSetup>
          </div>
        </div>
        <TooltipActionButton
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0"
          onClick={() => void setHint({ ...hint, answered: true })}
          label={t("chat.search_language.dismiss")}
          icon={<X className="icon-xs" />}
        />
      </div>
    </output>
  )
}

export default WebSearchProviderNotice
