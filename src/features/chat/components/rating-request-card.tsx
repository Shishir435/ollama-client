import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useSetting } from "@/hooks/use-setting"
import { openExternalUrl } from "@/lib/browser-api"
import { ANSWERS_BEFORE_RATING_REQUEST, reviewUrl } from "@/lib/rating-request"
import { SETTINGS } from "@/lib/storage/settings"

/** Asks for a store review once. Either answer closes it for good. */
export const RatingRequestCard = () => {
  const { t } = useTranslation()
  const [request, setRequest] = useSetting(SETTINGS.RATING_REQUEST)
  if (request.closed || !(request.answers >= ANSWERS_BEFORE_RATING_REQUEST))
    return null

  const close = () => setRequest((current) => ({ ...current, closed: true }))
  return (
    <section
      aria-label={t("rating.title")}
      className="flex w-full max-w-sm flex-col gap-2 rounded-control border border-border p-3 text-center">
      <p className="text-sm font-medium">{t("rating.title")}</p>
      <p className="text-xs text-muted-foreground">{t("rating.message")}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          {t("rating.dismiss")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            openExternalUrl(reviewUrl())
            close()
          }}>
          {t("rating.review")}
        </Button>
      </div>
    </section>
  )
}
