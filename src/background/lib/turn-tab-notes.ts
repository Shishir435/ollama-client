import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { isTemporaryChatId } from "@/lib/temporary-chat"

/**
 * The active-tab line each user message was sent with, for this browser session.
 *
 * A local model reuses its work on a conversation only up to the first byte
 * that changed. The line belongs to one turn, so leaving it out of the next
 * request made the model read the previous question and answer again. Replaying
 * it keeps the history identical.
 *
 * Kept in `chrome.storage.session`: it survives a worker restart, never
 * reaches disk, and is worth nothing once the model has been unloaded.
 */

const KEY = STORAGE_KEYS.CHAT.TURN_TAB_NOTES
const MAX_NOTES = 200

let notes: Promise<Map<string, string>> | undefined

const sessionArea = () => browser.storage?.session

const isEntry = (value: unknown): value is [string, string] =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((part) => typeof part === "string")

const loaded = (): Promise<Map<string, string>> => {
  notes ??= (async () => {
    try {
      const stored = (await sessionArea()?.get(KEY))?.[KEY]
      return new Map(Array.isArray(stored) ? stored.filter(isEntry) : [])
    } catch {
      return new Map<string, string>()
    }
  })()
  return notes
}

const persist = async (map: Map<string, string>): Promise<void> => {
  try {
    /** A temporary chat's notes stay in this worker; losing them is harmless. */
    await sessionArea()?.set({
      [KEY]: [...map].filter(([key]) => !isTemporaryChatId(key.split("##")[0]))
    })
  } catch {
    /** Memory still holds it; losing it only costs the model a re-read. */
  }
}

type MessageId = number | string

/**
 * The model that was sent the notes. Another model has nothing to reuse and
 * must not learn about tabs from turns it did not answer, so it finds none.
 */
export interface TabNoteReader {
  sessionId: string
  providerId: string
  model: string
}

const noteKey = (
  { sessionId, providerId, model }: TabNoteReader,
  messageId: MessageId
) => `${sessionId}##${messageId}##${providerId}##${model}`

/** Records the note this turn was sent with; an empty one forgets an earlier send. */
export const rememberTabNote = async (
  reader: TabNoteReader,
  messageId: MessageId,
  note: string
): Promise<void> => {
  const map = await loaded()
  const key = noteKey(reader, messageId)
  if ((map.get(key) ?? "") === note) return
  map.delete(key)
  if (note) map.set(key, note)
  for (const oldest of map.keys()) {
    if (map.size <= MAX_NOTES) break
    map.delete(oldest)
  }
  await persist(map)
}

export const recallTabNotes = async (
  reader: TabNoteReader
): Promise<(messageId: MessageId) => string | undefined> => {
  const map = await loaded()
  return (messageId) => map.get(noteKey(reader, messageId))
}

export const forgetTabNotes = async (sessionId: string): Promise<void> => {
  const map = await loaded()
  const before = map.size
  for (const key of map.keys())
    if (key.startsWith(`${sessionId}##`)) map.delete(key)
  if (map.size !== before) await persist(map)
}

/** Forget the loaded copy; tests reload from storage as a fresh worker would. */
export const resetTabNotesForTests = (): void => {
  notes = undefined
}
