import { ExternalLink } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { openExternalUrl } from "@/lib/browser-api"
import { EXTERNAL_URLS } from "@/lib/constants/urls"

/**
 * The way out when Ollama never answers: a stopped server and one that was
 * never installed look the same from here, so the download link covers both.
 */
export const OllamaInstallLink = ({ className }: { className?: string }) => {
  const { t } = useTranslation()
  return (
    <Button
      type="button"
      variant="link"
      className={className ?? "h-auto self-start px-0 text-xs"}
      onClick={() => openExternalUrl(EXTERNAL_URLS.OLLAMA_DOWNLOAD)}>
      <ExternalLink className="icon-xs" />
      {t("welcome.status.connection_failed.download")}
    </Button>
  )
}
