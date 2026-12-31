import {
  extractPromptTemplateVariables,
  resolvePromptTemplateVariables
} from "@/lib/prompt-template-variables"
import type { PromptTemplate } from "@/types"

/** What the selection toolbar may know of a saved prompt; its text stays in the extension. */
export interface SavedSelectionPrompt {
  id: string
  title: string
}

const FILLED_ON_A_PAGE = new Set(["selection", "date", "time"])

/**
 * A saved prompt belongs in the toolbar when it says where the selected text
 * goes. The page can read the toolbar's list, so a prompt that was not written
 * for page text never shows its title there; one that also needs a tab or the
 * clipboard cannot be filled in from a page.
 */
export const worksOnSelection = ({
  userPrompt
}: Pick<PromptTemplate, "userPrompt">): boolean => {
  const names = extractPromptTemplateVariables(userPrompt)
  return (
    names.includes("selection") &&
    names.every((name) => FILLED_ON_A_PAGE.has(name))
  )
}

export const fillSavedPrompt = (
  { userPrompt }: Pick<PromptTemplate, "userPrompt">,
  selection: string
): string => resolvePromptTemplateVariables(userPrompt, { selection })
