import { useTranslation } from "react-i18next"
import { useSelectionOverlay } from "../selection-overlay-context"
import type { SelectionActionId } from "../types"

const PREFIX = "saved:"

export const savedPromptValue = (id: string) => `${PREFIX}${id}`

/** The user's own prompts, as a group inside an action `<select>`. */
export function SavedPromptOptions() {
  const { t } = useTranslation()
  const { savedPrompts = [] } = useSelectionOverlay()
  if (savedPrompts.length === 0) return null
  return (
    <optgroup label={t("selection_button.panel.saved_prompts")}>
      {savedPrompts.map(({ id, title }) => (
        <option key={id} value={savedPromptValue(id)}>
          {title}
        </option>
      ))}
    </optgroup>
  )
}

/** Runs what was picked in an action `<select>`: a saved prompt or an action. */
export const useRunPicked = () => {
  const { savedPrompts = [], actions } = useSelectionOverlay()
  return (value: string) => {
    const saved = savedPrompts.find(({ id }) => savedPromptValue(id) === value)
    if (saved) actions.runSavedPrompt(saved)
    else actions.runAction(value as SelectionActionId)
  }
}
