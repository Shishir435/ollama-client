import type { TabNoteReader } from "@/background/lib/turn-tab-notes"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatMessage } from "@/types"

/**
 * What stood before each question when a local model was sent it: the page or
 * file text, and the rule for using it.
 *
 * A saved question is only what the user typed. The next request therefore
 * moved the same page from the first question to the newest one, and the model
 * read it and everything after it again. When the newest question brings the
 * very text an earlier one had, that text stays where it was instead.
 *
 * Kept in `chrome.storage.session`: it survives a worker restart, never
 * reaches disk, and is worth nothing once the model has been unloaded.
 */

const KEY = STORAGE_KEYS.CHAT.SENT_CONTEXT
/** The browser gives all of session storage 10 MB. */
const MAX_CHARS = 1_500_000
/** Below this, pointing to the text costs about as much as repeating it. */
const WORTH_KEEPING = 500

const SEPARATOR = "\n\n---\n\n"
const EARLIER = "(The <doc> blocks are the ones given earlier in this chat.)"

let sent: Promise<Map<string, string>> | undefined

const sessionArea = () => browser.storage?.session

const isEntry = (value: unknown): value is [string, string] =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((part) => typeof part === "string")

const loaded = (): Promise<Map<string, string>> => {
  sent ??= (async () => {
    try {
      const stored = (await sessionArea()?.get(KEY))?.[KEY]
      return new Map(Array.isArray(stored) ? stored.filter(isEntry) : [])
    } catch {
      return new Map<string, string>()
    }
  })()
  return sent
}

const persist = async (map: Map<string, string>): Promise<void> => {
  try {
    await sessionArea()?.set({
      [KEY]: [...map].filter(([key]) => !isTemporaryChatId(key.split("##")[0]))
    })
  } catch {
    /** Memory still holds it; losing it only costs the model a re-read. */
  }
}

type MessageId = number | string

const keyOf = (
  { sessionId, providerId, model }: TabNoteReader,
  messageId: MessageId
) => `${sessionId}##${messageId}##${providerId}##${model}`

const docsOf = (prefix: string): string => {
  const start = prefix.indexOf("<doc ")
  const end = prefix.lastIndexOf("</doc>")
  return start === -1 || end < start ? "" : prefix.slice(start, end + 6)
}

/** The part of a message's prompt that stands before what the user typed. */
export const contextPrefix = (content: string, typed: string): string =>
  content.length > typed.length && content.endsWith(typed)
    ? content.slice(0, content.length - typed.length)
    : ""

export const lastQuestion = (messages: readonly ChatMessage[]): number =>
  messages.map(({ role }) => role).lastIndexOf("user")

/** Whether any question of this chat went to this model with text of its own. */
export const hasSentContext = async (
  reader: TabNoteReader,
  messages: readonly ChatMessage[]
): Promise<boolean> => {
  const map = await loaded()
  return messages.some(
    ({ id }) => id !== undefined && map.has(keyOf(reader, id))
  )
}

/**
 * Puts the text of an earlier question back when the newest one brings the
 * same, and returns what then stands before the newest one.
 *
 * Every word put back is one this request sends anyway. Anything else that
 * stood there, such as another page or a memory from a chat deleted since, is
 * left out, even though the model then reads again from that place on.
 */
export const reuseSentContext = async (
  messages: ChatMessage[],
  reader: TabNoteReader,
  prefix: string
): Promise<string> => {
  const docs = docsOf(prefix)
  if (docs.length < WORTH_KEEPING) return prefix
  const map = await loaded()
  const current = lastQuestion(messages)
  const before = (index: number): string => {
    const { role, id } = messages[index]
    return role === "user" && id !== undefined && index < current
      ? (map.get(keyOf(reader, id)) ?? "")
      : ""
  }
  const start = prefix.indexOf(docs)
  const rule = prefix.slice(0, start)
  const rest = prefix.slice(start + docs.length)
  const pointer = rule + EARLIER
  let given = false
  for (let index = 0; index < current; index += 1) {
    const text = before(index)
    const opening = given ? pointer : rule + docs
    if (!text.startsWith(opening)) continue
    given = true
    const same = text.slice(opening.length) === rest
    messages[index] = {
      ...messages[index],
      content: `${opening}${same ? rest : SEPARATOR}${messages[index].content}`
    }
  }
  return given ? pointer + rest : prefix
}

/** Records what stood before this question; nothing forgets an earlier send. */
export const rememberSentContext = async (
  reader: TabNoteReader,
  messageId: MessageId,
  prefix: string
): Promise<void> => {
  const map = await loaded()
  const key = keyOf(reader, messageId)
  if ((map.get(key) ?? "") === prefix) return
  map.delete(key)
  if (prefix) map.set(key, prefix)
  let size = 0
  for (const text of map.values()) size += text.length
  for (const [oldest, text] of map) {
    if (size <= MAX_CHARS) break
    size -= text.length
    map.delete(oldest)
  }
  await persist(map)
}

export const forgetSentContext = async (sessionId: string): Promise<void> => {
  const map = await loaded()
  const before = map.size
  for (const key of map.keys())
    if (key.startsWith(`${sessionId}##`)) map.delete(key)
  if (map.size !== before) await persist(map)
}

/** Forget the loaded copy; tests reload from storage as a fresh worker would. */
export const resetSentContextForTests = (): void => {
  sent = undefined
}
