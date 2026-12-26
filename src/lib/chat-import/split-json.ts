import { ChatImportError, MAX_CHAT_BYTES, MAX_JSON_DEPTH } from "./types"

export type JsonPiece = { text: string } | { error: "broken" | "too_large" }

const QUOTE = 0x22
const COMMA = 0x2c
const OPEN_ARRAY = 0x5b
const BACKSLASH = 0x5c
const CLOSE_ARRAY = 0x5d
const OPEN_OBJECT = 0x7b
const CLOSE_OBJECT = 0x7d

const isSpace = (byte: number): boolean =>
  byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09

/** The three bytes of a UTF-8 byte order mark. */
const isBom = (byte: number): boolean =>
  byte === 0xef || byte === 0xbb || byte === 0xbf

/**
 * Cut a JSON array into its elements without parsing the whole file.
 *
 * Only one element is held at a time, so a 200 MB export costs the size of its
 * largest chat, and an element that does not parse costs only itself. Every
 * byte JSON uses for structure is ASCII and never appears inside a multi-byte
 * UTF-8 character, so the cut can be made on bytes. A bare object, and one
 * object per line, are read as a list too.
 */
export async function* splitJson(
  chunks: AsyncIterable<Uint8Array>,
  maxBytes = MAX_CHAT_BYTES
): AsyncGenerator<JsonPiece> {
  let started = false
  let inArray = false
  let active = false
  let inString = false
  let escaped = false
  let depth = 0
  let size = 0
  let oversize = false
  let parts: Uint8Array[] = []

  const keep = (bytes: Uint8Array): void => {
    size += bytes.byteLength
    if (size > maxBytes) oversize = true
    if (oversize) parts = []
    else if (bytes.byteLength > 0) parts.push(bytes)
  }
  const finish = (): JsonPiece => {
    const decoder = new TextDecoder()
    const piece: JsonPiece = oversize
      ? { error: "too_large" }
      : {
          text:
            parts
              .map((part) => decoder.decode(part, { stream: true }))
              .join("") + decoder.decode()
        }
    active = false
    parts = []
    return piece
  }

  for await (const bytes of chunks) {
    let start = 0
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index]
      if (inString) {
        if (escaped) escaped = false
        else if (byte === BACKSLASH) escaped = true
        else if (byte === QUOTE) inString = false
        continue
      }
      if (!active) {
        if (isSpace(byte) || (!started && isBom(byte))) continue
        if (!started) {
          if (byte !== OPEN_ARRAY && byte !== OPEN_OBJECT)
            throw new ChatImportError("unrecognized")
          started = true
          if (byte === OPEN_ARRAY) {
            inArray = true
            continue
          }
        }
        if (byte === COMMA) continue
        if (byte === CLOSE_ARRAY) {
          inArray = false
          continue
        }
        active = true
        oversize = false
        depth = 0
        size = 0
        start = index
      }
      if (byte === QUOTE) inString = true
      else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) {
        depth += 1
        if (depth > MAX_JSON_DEPTH) oversize = true
      } else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
        if (depth > 0) {
          depth -= 1
          if (depth === 0) {
            keep(bytes.subarray(start, index + 1))
            yield finish()
          }
        } else {
          /** The list ended straight after a plain value such as a number. */
          keep(bytes.subarray(start, index))
          yield finish()
          if (byte === CLOSE_ARRAY) inArray = false
        }
      } else if (depth === 0 && (byte === COMMA || isSpace(byte))) {
        keep(bytes.subarray(start, index))
        yield finish()
      }
    }
    if (active) keep(bytes.subarray(start))
  }
  if (!started) throw new ChatImportError("unrecognized")
  if (active || inArray) yield { error: "broken" }
}
