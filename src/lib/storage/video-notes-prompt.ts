import Dexie from "dexie"

export const DEFAULT_VIDEO_NOTES_PROMPT = [
  "Write notes a viewer can skim in a minute. Use the speaker's own points, examples and numbers. Skip greetings, filler, sponsor reads and caption tags such as [Music].",
  "Keep comparisons, negatives and corrections exactly as the speaker states them. Never add facts or advice the speaker did not give.",
  "Match the language the speaker uses, including the balance of languages in mixed speech. Captions may spell English phonetically in another script.",
  "For Hinglish, use Roman Hinglish throughout, including headings. Keep English phrases in English and write the Hindi parts in Latin letters. For predominantly Hindi speech with occasional English technical terms, use Devanagari for Hindi and keep the terms in English."
].join("\n\n")

/** Longest saved prompt; backups reject longer ones, so saving does too. */
export const VIDEO_NOTES_PROMPT_MAX = 20_000

/**
 * Store only a user override. Profiles using the default pick up improvements
 * without a migration, and no captions or generated notes are persisted here.
 */
let database: Dexie | undefined
function prompts() {
  if (!database) {
    database = new Dexie("VideoNotesPreferences")
    database.version(1).stores({ prompts: "id" })
  }
  return database.table<{ id: string; text: string }, string>("prompts")
}

/** The saved override only, or null while the built-in default applies. */
export async function readVideoNotesOverride() {
  const row = await prompts().get("summary")
  return typeof row?.text === "string" && row.text.trim() ? row.text : null
}

export async function readVideoNotesPrompt() {
  return (await readVideoNotesOverride()) ?? DEFAULT_VIDEO_NOTES_PROMPT
}

export async function resetVideoNotesPrompt() {
  await prompts().delete("summary")
}

export async function saveVideoNotesPrompt(value: string) {
  const text = value.trim()
  if (!text || text === DEFAULT_VIDEO_NOTES_PROMPT)
    return resetVideoNotesPrompt()
  if (text.length > VIDEO_NOTES_PROMPT_MAX)
    throw new RangeError("Video notes prompt is too long")
  await prompts().put({ id: "summary", text })
}
