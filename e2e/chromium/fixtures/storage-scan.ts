import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import type { Page } from "@playwright/test"

/**
 * Every place an extension page can store something, searched for a text: the
 * OPFS files (the SQLite database is one), each IndexedDB database, the three
 * `chrome.storage` areas, local and session storage, and the caches. Returns
 * where it was found.
 *
 * Runs in any extension page, so it can also look after the panel has closed.
 */
export const findInExtensionStorage = (
  page: Page,
  text: string
): Promise<string[]> =>
  page.evaluate(async (needle) => {
    const found = new Set<string>()
    const encoded = [
      new TextEncoder().encode(needle),
      /** UTF-16, as some engines store strings. */
      new Uint8Array([...needle].flatMap((char) => [char.charCodeAt(0), 0]))
    ]
    const holds = (bytes: Uint8Array) =>
      encoded.some((pattern) => {
        for (
          let at = bytes.indexOf(pattern[0]);
          at !== -1;
          at = bytes.indexOf(pattern[0], at + 1)
        ) {
          if (pattern.every((byte, index) => bytes[at + index] === byte))
            return true
        }
        return false
      })
    const search = async (value: unknown, place: string): Promise<void> => {
      if (typeof value === "string") {
        if (value.includes(needle)) found.add(place)
      } else if (value instanceof ArrayBuffer) {
        if (holds(new Uint8Array(value))) found.add(place)
      } else if (ArrayBuffer.isView(value)) {
        const { buffer, byteOffset, byteLength } = value
        if (holds(new Uint8Array(buffer, byteOffset, byteLength)))
          found.add(place)
      } else if (value instanceof Blob) {
        await search(await value.arrayBuffer(), place)
      } else if (value instanceof Map || value instanceof Set) {
        for (const item of value) await search(item, place)
      } else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) {
          await search(key, place)
          await search(item, place)
        }
      }
    }

    /** A file written while it is read fails the read, so it is read again. */
    const readFile = async (
      handle: FileSystemFileHandle,
      triesLeft = 20
    ): Promise<ArrayBuffer> => {
      try {
        return await (await handle.getFile()).arrayBuffer()
      } catch (error) {
        if (triesLeft === 0) throw error
        await new Promise((resolve) => setTimeout(resolve, 50))
        return readFile(handle, triesLeft - 1)
      }
    }
    const searchDirectory = async (
      directory: FileSystemDirectoryHandle,
      path: string
    ): Promise<void> => {
      const entries = (
        directory as unknown as {
          entries: () => AsyncIterable<[string, FileSystemHandle]>
        }
      ).entries()
      for await (const [name, handle] of entries) {
        await search(name, `${path}/${name}`)
        if (handle.kind === "directory")
          await searchDirectory(
            handle as FileSystemDirectoryHandle,
            `${path}/${name}`
          )
        else
          await search(
            await readFile(handle as FileSystemFileHandle),
            `${path}/${name}`
          )
      }
    }
    await searchDirectory(await navigator.storage.getDirectory(), "opfs")

    const settled = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await settled(indexedDB.open(name))
      for (const store of db.objectStoreNames) {
        const objects = db.transaction(store).objectStore(store)
        const [values, keys] = await Promise.all([
          settled(objects.getAll()),
          settled(objects.getAllKeys())
        ])
        await search(values, `indexeddb/${name}/${store}`)
        await search(keys, `indexeddb/${name}/${store}`)
      }
      db.close()
    }

    for (const area of ["local", "session", "sync"] as const)
      for (const [key, value] of Object.entries(
        await chrome.storage[area].get(null)
      ))
        await search([key, value], `chrome.storage.${area}/${key}`)
    await search({ ...localStorage }, "localStorage")
    await search({ ...sessionStorage }, "sessionStorage")
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        await search(request.url, `caches/${name}`)
        const response = await cache.match(request)
        if (response)
          await search(await response.arrayBuffer(), `caches/${name}`)
      }
    }
    return [...found].sort()
  }, text)

/**
 * The same search over the raw files of the browser profile, whoever wrote
 * them. It also sees what an extension page cannot, such as freed pages of a
 * database, and misses only text the browser compressed.
 */
export const findInProfile = (userDataDir: string, text: string): string[] => {
  const patterns = [Buffer.from(text), Buffer.from(text, "utf16le")]
  const found: string[] = []
  for (const entry of readdirSync(userDataDir, {
    recursive: true,
    withFileTypes: true
  })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    let bytes: Buffer
    try {
      bytes = readFileSync(path)
    } catch {
      /** Removed since it was listed. */
      continue
    }
    if (patterns.some((pattern) => bytes.includes(pattern)))
      found.push(relative(userDataDir, path))
  }
  return found.sort()
}
