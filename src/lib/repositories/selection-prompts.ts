import { initSQLite, query } from "@/lib/sqlite/db"

export interface StoredPromptText {
  id: string
  title: string
  userPrompt: string
  systemPrompt?: string
}

const text = (value: unknown): string =>
  typeof value === "string" ? value : ""

/**
 * The saved prompts as the selection toolbar needs them. The worker reads the
 * rows alone: the library with its import, defaults and checks belongs to the
 * pages that edit it, and none of its defaults takes a selection.
 */
export const listPromptTexts = async (): Promise<StoredPromptText[]> => {
  await initSQLite()
  const rows = await query(
    "SELECT id, title, userPrompt, systemPrompt FROM prompt_templates ORDER BY sortOrder ASC, createdAt ASC"
  )
  return rows.map(({ id, title, userPrompt, systemPrompt }) => ({
    id: String(id),
    title: text(title),
    userPrompt: text(userPrompt),
    ...(systemPrompt ? { systemPrompt: text(systemPrompt) } : {})
  }))
}
