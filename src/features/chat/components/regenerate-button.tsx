import { ChevronDown } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { ModelMenu } from "@/features/model/components/model-menu"
import type { SelectedModelRef } from "@/types"

const TRIGGER_CLASS =
  "group relative flex h-6 w-4 items-center justify-center rounded-control bg-transparent text-muted-foreground hover:bg-state-hover hover:text-foreground"

export interface RegenerateButtonProps {
  model: string
  onSelectModel: (model: SelectedModelRef) => void
}

/**
 * The model picker beside the Regenerate button: a chevron that opens the
 * model menu and regenerates the reply with whichever model is chosen. Plain
 * Regenerate is the button next to it.
 *
 * The menu is mounted by the first click. Every answer has this button, and a
 * closed menu still reads settings and watches the catalog of every provider.
 */
export const RegenerateButton = ({
  model: _model,
  onSelectModel
}: RegenerateButtonProps) => {
  const { t } = useTranslation()
  const label = t("chat.actions.regenerate_with_model")

  const [wanted, setWanted] = useState(false)

  if (!wanted)
    return (
      <TooltipActionButton
        variant="ghost"
        size="icon"
        label={label}
        aria-haspopup="dialog"
        className={TRIGGER_CLASS}
        onClick={() => setWanted(true)}
        icon={<ChevronDown className="icon-xs" />}
      />
    )

  return (
    <ModelMenu
      openOnMount
      trigger={
        <Button
          size="icon"
          variant="ghost"
          aria-label={label}
          className={TRIGGER_CLASS}>
          <ChevronDown className="icon-xs" />
        </Button>
      }
      onSelectModel={onSelectModel}
      tooltipTextContent={label}
    />
  )
}
