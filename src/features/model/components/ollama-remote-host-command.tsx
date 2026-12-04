import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/features/chat/components/copy-button"
import {
  detectOllamaHostOs,
  OLLAMA_REMOTE_HOST_COMMANDS,
  type OllamaHostOs
} from "@/lib/onboarding/provider-connection"

const OS_OPTIONS: OllamaHostOs[] = ["macos", "windows", "linux"]

/**
 * The fix for an Ollama on another computer that answers nobody but itself.
 * The command runs on that computer, whose system this one cannot know, so
 * every system is one press away rather than hidden behind details.
 */
export const OllamaRemoteHostCommand = () => {
  const { t } = useTranslation()
  const [os, setOs] = useState<OllamaHostOs>(() => detectOllamaHostOs())
  const command = OLLAMA_REMOTE_HOST_COMMANDS[os]

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-foreground">
        {t("onboarding.provider.remote_host.lead")}
      </p>
      <fieldset className="flex flex-wrap gap-1">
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
      <div className="flex items-start gap-1 rounded-control bg-muted p-2 text-foreground">
        <code className="min-w-0 flex-1 font-mono text-xs whitespace-pre-wrap break-all select-all">
          {command}
        </code>
        <CopyButton text={command} />
      </div>
      <p className="text-xs text-muted-foreground">
        {t("onboarding.provider.remote_host.after")}
      </p>
    </div>
  )
}
