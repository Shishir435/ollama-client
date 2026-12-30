import { useTranslation } from "react-i18next"
import { SettingsFormField } from "@/components/settings"
import { Button } from "@/components/ui/button"
import { getWebSearchBackend } from "@/lib/tools/web-search"
import { useWebSearchConfig } from "../stores/web-search-config-store"
import { WebSearchKeyField } from "./web-search-key-field"

const ID = "ollama-search-key"

/**
 * The ollama.com key where people look for it, beside the local server. It is
 * the one the web search page shows, and the local server never gets it.
 */
export const OllamaSearchKey = ({
  onOpenWebSearch
}: {
  onOpenWebSearch: () => void
}) => {
  const { t } = useTranslation()
  const { config } = useWebSearchConfig()
  return (
    <SettingsFormField
      htmlFor={ID}
      label={t("settings.providers.ollama_search_key.label")}
      description={
        <>
          {t("settings.providers.ollama_search_key.description")}{" "}
          <a
            href={getWebSearchBackend("ollama")?.apiKeyUrl}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-foreground underline underline-offset-2">
            {t("settings.web_search.get_key")}
          </a>
        </>
      }>
      <WebSearchKeyField id={ID} provider="ollama" />
      {(config.provider !== "ollama" || !config.enabled) && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {t("settings.providers.ollama_search_key.not_used")}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenWebSearch}>
            {t("settings.web_search.title")}
          </Button>
        </div>
      )}
    </SettingsFormField>
  )
}
