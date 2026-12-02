import type { MigrationDatabase } from "./database"

/**
 * The default "Research Outline" template shipped with a Tailwind upgrade
 * find/replace accident: `outline` became `outline-solid` in its prompt and tag.
 * Only a row whose prompt still equals the shipped text exactly is repaired, so
 * a template the user edited is never touched.
 */
export const CORRUPTED_RESEARCH_OUTLINE_PROMPT =
  "Create a comprehensive research outline-solid for the following topic, including main sections, key questions, and potential sources."

export const REPAIRED_RESEARCH_OUTLINE_PROMPT =
  "Create a comprehensive research outline for the following topic, including main sections, key questions, and potential sources."

/** Shared with the legacy-library import, which can bring the same text in later. */
export const REPAIR_RESEARCH_OUTLINE_SQL = `
  UPDATE prompt_templates
     SET userPrompt = ?,
         tags = REPLACE(tags, '"outline-solid"', '"outline"')
   WHERE userPrompt = ?
`

export const REPAIR_RESEARCH_OUTLINE_PARAMS = [
  REPAIRED_RESEARCH_OUTLINE_PROMPT,
  CORRUPTED_RESEARCH_OUTLINE_PROMPT
]

/** Restore the corrupted default prompt template in stored rows. */
export const repairResearchOutlinePrompt = (db: MigrationDatabase): void => {
  db.run(REPAIR_RESEARCH_OUTLINE_SQL, REPAIR_RESEARCH_OUTLINE_PARAMS)
}
