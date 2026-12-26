import JSZip from "jszip"
import { ChatImportError, MAX_JSON_BYTES, MAX_ZIP_BYTES } from "./types"

/** Some bytes of one JSON file, and how far through that file they reach. */
export interface FileChunk {
  bytes: Uint8Array
  fraction: number
}

/** One JSON file of chats; ChatGPT splits a large export into several. */
export type ChatFilePart = (signal: AbortSignal) => AsyncIterable<FileChunk>

export type OpenedImportFile =
  | { kind: "backup" }
  | { kind: "chats"; parts: ChatFilePart[] }

const READ_BYTES = 2 * 1024 * 1024
const BACKUP_MANIFEST = "manifest.json"
const CONVERSATIONS = /(?:^|\/)conversations(?:-(\d+))?\.json$/

const readFile = (file: Blob): ChatFilePart =>
  async function* (signal) {
    for (let start = 0; start < file.size; start += READ_BYTES) {
      signal.throwIfAborted()
      const end = Math.min(start + READ_BYTES, file.size)
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await file.slice(start, end).arrayBuffer())
      } catch (error) {
        /** The file was moved or changed after it was picked. */
        throw new ChatImportError("unreadable", error)
      }
      yield { bytes, fraction: end / file.size }
    }
  }

/** JSZip's typings leave out the method its own `async()` is built on. */
type StreamingEntry = JSZip.JSZipObject & {
  internalStream: (type: "uint8array") => JSZip.JSZipStreamHelper<Uint8Array>
}

/**
 * Unpack one entry a piece at a time, pausing between pieces. The entry is
 * never held whole, and one that unpacks past the limit is stopped there.
 */
const readEntry = (entry: JSZip.JSZipObject): ChatFilePart =>
  async function* (signal) {
    const stream = (entry as StreamingEntry).internalStream("uint8array")
    const waiting: FileChunk[] = []
    let done = false
    let failure: unknown
    let wake: () => void = () => {}
    stream
      .on("data", (bytes, { percent }) => {
        waiting.push({ bytes, fraction: (percent ?? 0) / 100 })
        stream.pause()
        wake()
      })
      .on("error", (error) => {
        failure = error
        done = true
        wake()
      })
      .on("end", () => {
        done = true
        wake()
      })
    let total = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        const chunk = waiting.shift()
        if (chunk) {
          total += chunk.bytes.byteLength
          if (total > MAX_JSON_BYTES) throw new ChatImportError("too_large")
          yield chunk
          continue
        }
        if (failure) throw new ChatImportError("unreadable", failure)
        if (done) return
        const next = new Promise<void>((resolve) => {
          wake = resolve
        })
        stream.resume()
        await next
      }
    } finally {
      stream.pause()
    }
  }

/** Our own backups start with their manifest, so a large one is not unpacked. */
const startsWithManifest = (head: Uint8Array): boolean => {
  const nameLength = head[26] + head[27] * 256
  return (
    nameLength === BACKUP_MANIFEST.length &&
    new TextDecoder().decode(head.subarray(30, 30 + nameLength)) ===
      BACKUP_MANIFEST
  )
}

/** Tell a backup from a chat export by what the file holds, not by its name. */
export const openImportFile = async (file: Blob): Promise<OpenedImportFile> => {
  let head: Uint8Array
  try {
    head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
  } catch (error) {
    throw new ChatImportError("unreadable", error)
  }
  const isZip =
    head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4
  if (!isZip) {
    if (file.size > MAX_JSON_BYTES) throw new ChatImportError("too_large")
    return { kind: "chats", parts: [readFile(file)] }
  }
  if (startsWithManifest(head)) return { kind: "backup" }
  if (file.size > MAX_ZIP_BYTES) throw new ChatImportError("too_large")
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(file)
  } catch (error) {
    throw new ChatImportError("unreadable", error)
  }
  if (zip.file(BACKUP_MANIFEST)) return { kind: "backup" }
  const parts = zip
    .file(CONVERSATIONS)
    .map((entry) => ({
      entry,
      order: Number(CONVERSATIONS.exec(entry.name)?.[1] ?? -1)
    }))
    .sort((a, b) => a.order - b.order)
    .map(({ entry }) => readEntry(entry))
  if (parts.length === 0) throw new ChatImportError("unrecognized")
  return { kind: "chats", parts }
}
