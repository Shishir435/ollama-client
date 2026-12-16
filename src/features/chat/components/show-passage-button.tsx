import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { pagePassage, highlightPassage } from "../lib/citation-passage"

export function ShowPassageButton({
  source
}: {
  source: { title: string; content: string; fileId?: string }
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const passage = pagePassage(source.title, source.content, source.fileId)
  if (!passage) return null
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={async () => {
        const result = await highlightPassage(passage).catch(() => undefined)
        if (result !== "ok")
          toast({
            title: t(
              result === "closed"
                ? "smart.jumpClosed"
                : result === "denied"
                  ? "smart.jumpDenied"
                  : result === "notFound"
                    ? "smart.jumpNotFound"
                    : "smart.jumpError"
            ),
            variant: "destructive"
          })
      }}>
      {t("smart.jump")}
    </Button>
  )
}
