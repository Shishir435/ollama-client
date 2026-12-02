import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/features/chat/components/copy-button"
import {
  detectOllamaHostOs,
  OLLAMA_ORIGINS_COMMANDS,
  type OllamaHostOs
} from "@/lib/onboarding/provider-connection"

/** Bare `olc` starts Ollama already configured for this extension. */
const OLC_COMMAND = "olc"

const OS_OPTIONS: OllamaHostOs[] = ["macos", "windows", "linux"]

/**
 * The fix for Ollama refusing this extension, in plain words with the one
 * command for the user's own system. Other systems, the service steps and the
 * `olc` shortcut sit behind "Show details": a non-developer needs the command
 * and a restart, not the option list. The desktop apps on macOS and Windows
 * own the port, so `ollama serve` only works on Linux.
 */
export const OllamaOriginsCommand = () => {
  const { t } = useTranslation()
  const [os, setOs] = useState<OllamaHostOs>(() => detectOllamaHostOs())
  const [showDetails, setShowDetails] = useState(false)
  const command = OLLAMA_ORIGINS_COMMANDS[os]
  const detailsId = useId()

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-foreground">
        {t("onboarding.provider.origins.lead")}
      </p>
      <div className="flex items-center gap-1 rounded-control bg-muted p-2 text-foreground">
        <code className="min-w-0 flex-1 break-all font-mono text-xs select-all">
          {command}
        </code>
        <CopyButton text={command} />
      </div>
      <Button
        type="button"
        variant="link"
        className="h-auto self-start px-0 text-xs"
        aria-expanded={showDetails}
        aria-controls={detailsId}
        onClick={() => setShowDetails((current) => !current)}>
        {t(
          showDetails
            ? "onboarding.provider.origins.hide_details"
            : "onboarding.provider.origins.show_details"
        )}
      </Button>
      {showDetails && (
        <div id={detailsId} className="flex flex-col gap-2">
          <fieldset className="flex gap-1">
            <legend className="sr-only">
              {t("onboarding.provider.origins.os_label")}
            </legend>
            {OS_OPTIONS.map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={option === os ? "secondary" : "ghost"}
                aria-pressed={option === os}
                onClick={() => setOs(option)}>
                {t(`onboarding.provider.origins.${option}`)}
              </Button>
            ))}
          </fieldset>
          {os !== "linux" && (
            <p className="text-xs text-muted-foreground">
              {t("onboarding.provider.origins.quit_first")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t(`onboarding.provider.origins.${os}_steps`)}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("onboarding.provider.origins.olc_hint")}
          </p>
          <div className="flex items-center gap-1 rounded-control bg-muted p-2 text-foreground">
            <code className="min-w-0 flex-1 font-mono text-xs select-all">
              {OLC_COMMAND}
            </code>
            <CopyButton text={OLC_COMMAND} />
          </div>
        </div>
      )}
    </div>
  )
}
