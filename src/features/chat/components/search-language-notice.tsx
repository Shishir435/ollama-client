import { Languages, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { useSetting } from "@/hooks/use-setting"
import { openOptionsInTab, runtime } from "@/lib/browser-api"
import { SETTINGS } from "@/lib/storage/settings"

const nameOf = (language: string, shownIn: string): string => {
  try {
    return (
      new Intl.DisplayNames([shownIn], { type: "language" }).of(language) ??
      language
    )
  } catch {
    return language
  }
}

/**
 * Offers a multilingual search model to someone who asked in one language
 * about a page or file in another. Shown until answered, then never again:
 * looking at the setting counts as an answer too.
 */
const SearchLanguageNotice = () => {
  const { t, i18n } = useTranslation()
  const [hint, setHint] = useSetting(SETTINGS.SEARCH_LANGUAGE_HINT)
  if (!hint?.language) return null

  const answered = () => void setHint({ language: null })
  const choose = () => {
    answered()
    void openOptionsInTab(
      runtime.getURL("options.html?tab=knowledge&focus=embeddings-model-select")
    )
  }

  return (
    <output className="mx-2 block rounded-panel border border-stroke-control bg-surface-sunken p-3">
      <div className="flex items-start gap-2.5">
        <Languages className="icon-sm mt-0.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">
            {t("chat.search_language.title", {
              language: nameOf(hint.language, i18n.language)
            })}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("chat.search_language.description")}
          </p>
          <div className="mt-2">
            <Button size="sm" variant="outline" onClick={choose}>
              {t("chat.search_language.action")}
            </Button>
          </div>
        </div>
        <TooltipActionButton
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0"
          onClick={answered}
          label={t("chat.search_language.dismiss")}
          icon={<X className="icon-xs" />}
        />
      </div>
    </output>
  )
}

export default SearchLanguageNotice
