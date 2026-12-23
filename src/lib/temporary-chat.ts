/**
 * A temporary chat is recognised by its ids alone.
 *
 * The database owner keeps every row that names one of these ids in a second,
 * in-memory database (see persistence/temporary-db.ts), so nothing above it
 * has to remember to ask. The other stores that key data by chat, turn or
 * message check the same ids before they write.
 *
 * Matching is always on the whole value: a message that quotes an id is text.
 */

const CHAT_PREFIX = "temporary-chat:"
const TURN_PREFIX = "temporary-turn:"
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
/** The workspace a chat was started in travels in its id, not in the stored membership list. */
const CHAT_ID = new RegExp(`^${CHAT_PREFIX}(${UUID})(?::([\\s\\S]+))?$`)
const TURN_ID = new RegExp(`^${TURN_PREFIX}${UUID}$`)

/**
 * Rows of temporary chats are numbered from here up. SQLite counts saved rows
 * from 1, so the two ranges can never meet, and every id stays a safe integer.
 */
export const TEMPORARY_ROW_ID_MIN = 2 ** 52
const TEMPORARY_ROW_ID_MAX = Number.MAX_SAFE_INTEGER

export const createTemporaryChatId = (workspaceId = ""): string =>
  `${CHAT_PREFIX}${crypto.randomUUID()}${workspaceId ? `:${workspaceId}` : ""}`

export const isTemporaryChatId = (id: unknown): id is string =>
  typeof id === "string" && CHAT_ID.test(id)

/** The workspace a temporary chat was started in; undefined for any other chat. */
export const temporaryChatWorkspace = (id: string): string | undefined =>
  CHAT_ID.exec(id)?.[2]

/**
 * The id a chat has once it is saved: its own, or for a temporary chat the one
 * it gets when it is kept. Marks made with it survive the change.
 */
export const savedChatId = (id: string): string => CHAT_ID.exec(id)?.[1] ?? id

export const isTemporaryTurnId = (id: unknown): id is string =>
  typeof id === "string" && TURN_ID.test(id)

export const isTemporaryRowId = (id: unknown): id is number =>
  typeof id === "number" &&
  id >= TEMPORARY_ROW_ID_MIN &&
  id <= TEMPORARY_ROW_ID_MAX

/** Any value that names a temporary chat, one of its turns or one of its rows. */
export const isTemporaryId = (value: unknown): boolean =>
  isTemporaryRowId(value) ||
  isTemporaryChatId(value) ||
  isTemporaryTurnId(value)

/**
 * Rewrite what a stored value says about its own chat, for a chat that is
 * being kept: the chat's new id, and turn ids without the temporary mark.
 */
export const withoutTemporaryIds = <T>(
  value: T,
  from: string,
  to: string
): T =>
  value === undefined || value === null
    ? value
    : (JSON.parse(
        JSON.stringify(value)
          .replaceAll(JSON.stringify(from).slice(1, -1), to)
          .replace(new RegExp(`${TURN_PREFIX}(${UUID})`, "g"), "$1")
      ) as T)

/** Turns are stored under their own id, so a temporary chat's turns are marked too. */
export const createTurnId = (sessionId: string): string =>
  isTemporaryChatId(sessionId)
    ? `${TURN_PREFIX}${crypto.randomUUID()}`
    : (globalThis.crypto?.randomUUID?.() ??
      `turn-${Date.now()}-${Math.random().toString(36).slice(2)}`)
