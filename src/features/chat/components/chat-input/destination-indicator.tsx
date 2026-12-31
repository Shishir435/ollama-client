import { Globe, Laptop } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { resolvePromptDestination } from "@/lib/providers/destination"

/**
 * A quiet glyph in the composer saying where the next prompt goes: this
 * device, or another machine named by host. A panel with room for it spells
 * the place out. It is not a control; it takes focus only so the keyboard can
 * reach the explanation. Nothing shows until a model is selected, its provider
 * is known and its address is readable.
 */
export const DestinationIndicator = () => {
  const { t } = useTranslation()
  const {
    selectedModel,
    selectedProviderId,
    selectedProviderBaseUrl,
    selectedProviderKnown
  } = useProviderModels()

  /** An unresolved provider would read as the Ollama fallback: say nothing. */
  const destination =
    selectedModel && selectedProviderKnown
      ? resolvePromptDestination({
          id: selectedProviderId,
          baseUrl: selectedProviderBaseUrl
        })
      : null
  if (!destination) return null

  const isRemote = destination.kind === "remote"
  const label = isRemote
    ? t("chat.destination.remote", { host: destination.host })
    : t("chat.destination.device")
  const Icon = isRemote ? Globe : Laptop

  return (
    <TooltipActionButton
      label={label}
      tooltip={
        isRemote
          ? t("chat.destination.remote_hint", { host: destination.host })
          : t("chat.destination.device_hint")
      }
      icon={
        <>
          <Icon className="icon-sm" aria-hidden="true" />
          <span className="hidden max-w-32 truncate text-xs @md:inline">
            {isRemote ? destination.host : t("chat.destination.device_short")}
          </span>
        </>
      }
      type="button"
      variant="ghost"
      size="icon"
      className="shrink-0 cursor-default gap-1 @md:w-auto @md:px-1.5 rounded-control text-muted-foreground hover:bg-transparent hover:text-muted-foreground"
    />
  )
}
