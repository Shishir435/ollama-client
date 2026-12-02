import type { TFunction } from "i18next"
import { DEFAULT_PROMPT_TEMPLATES } from "@/lib/constants"
import type { PromptTemplate } from "@/types/ui-state"

const FIELDS = ["title", "description", "category", "userPrompt"] as const

const SHIPPED = new Map(
  DEFAULT_PROMPT_TEMPLATES.map((template) => [template.id, template])
)

/**
 * Shows a built-in template in the user's language without storing a
 * translation. The library is seeded into SQLite in English, so a field is
 * translated only while the stored text still equals the shipped English: a
 * field the user edited is shown verbatim, and a template whose id is not a
 * built-in is returned untouched. Nothing is written back, so switching
 * language retranslates and no migration is needed.
 */
export const localizeBuiltInTemplate = (
  template: PromptTemplate,
  t: TFunction
): PromptTemplate => {
  const shipped = SHIPPED.get(template.id)
  if (!shipped) return template
  const key = template.id.replaceAll("-", "_")
  const next = { ...template }
  for (const field of FIELDS) {
    if (template[field] !== shipped[field]) continue
    next[field] = t(`prompts.built_in.${key}.${field}`)
  }
  return next
}

/**
 * An edit as it should be stored. The editor submits every field as shown, so
 * a translated field the user did not touch would otherwise be saved as the
 * translation and stop following the language. Such a field is dropped from
 * the update, leaving the stored English in place.
 */
export const withoutUntouchedTranslations = (
  updated: Partial<PromptTemplate>,
  stored: PromptTemplate | undefined,
  t: TFunction
): Partial<PromptTemplate> => {
  if (!stored) return updated
  const shown = localizeBuiltInTemplate(stored, t)
  const next = { ...updated }
  for (const field of FIELDS) {
    if (
      field in next &&
      next[field] === shown[field] &&
      shown[field] !== stored[field]
    ) {
      delete next[field]
    }
  }
  return next
}
