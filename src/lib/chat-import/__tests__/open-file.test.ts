import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { type ChatFilePart, openImportFile } from "../open-file"

const zipOf = async (files: Record<string, string>): Promise<Blob> => {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  return new Blob([
    await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
  ])
}
const readAll = async (
  part: ChatFilePart,
  signal = new AbortController().signal
) => {
  const chunks: Uint8Array[] = []
  let fraction = 0
  for await (const chunk of part(signal)) {
    chunks.push(chunk.bytes)
    expect(chunk.fraction).toBeGreaterThanOrEqual(fraction)
    fraction = chunk.fraction
  }
  return new Blob(chunks as BlobPart[]).text()
}
const partsOf = async (file: Blob) => {
  const opened = await openImportFile(file)
  if (opened.kind !== "chats") throw new Error("a backup")
  return opened.parts
}

describe("openImportFile", () => {
  it("knows our own backup wherever its manifest is, whatever its name", async () => {
    const first = await zipOf({ "manifest.json": "{}", "chat.sqlite": "x" })
    const last = await zipOf({ "chat.sqlite": "x", "manifest.json": "{}" })
    for (const file of [first, last, new File([first], "chats.json")])
      expect(await openImportFile(file)).toEqual({ kind: "backup" })
  })

  it("reads the numbered files of a ChatGPT ZIP in order and nothing else", async () => {
    const parts = await partsOf(
      await zipOf({
        "export/conversations-010.json": "[10]",
        "export/conversations-002.json": "[2]",
        "export/shared_conversations.json": "[0]",
        "chat.html": "<script></script>",
        "user.json": "{}"
      })
    )
    expect(await Promise.all(parts.map((part) => readAll(part)))).toEqual([
      "[2]",
      "[10]"
    ])
  })

  it("unpacks a large entry piece by piece and can be read twice", async () => {
    const text = JSON.stringify(
      Array.from({ length: 40_000 }, (_, id) => ({ id, text: `row ${id}` }))
    )
    const [part] = await partsOf(await zipOf({ "conversations.json": text }))
    let pieces = 0
    for await (const _ of part(new AbortController().signal)) pieces += 1
    expect(pieces).toBeGreaterThan(5)
    expect(await readAll(part)).toBe(text)
  })

  it("stops when cancelled", async () => {
    const [part] = await partsOf(
      await zipOf({ "conversations.json": "x".repeat(500_000) })
    )
    const controller = new AbortController()
    await expect(async () => {
      for await (const _ of part(controller.signal)) controller.abort()
    }).rejects.toMatchObject({ name: "AbortError" })
  })

  it("reports a ZIP without chats and a damaged ZIP", async () => {
    await expect(
      openImportFile(await zipOf({ "photo.txt": "x" }))
    ).rejects.toMatchObject({ code: "unrecognized" })
    const whole = await zipOf({ "conversations.json": "[]" })
    await expect(
      openImportFile(whole.slice(0, whole.size - 40))
    ).rejects.toMatchObject({ code: "unreadable" })
  })

  it("refuses files over the limits before reading them", async () => {
    const sized = (head: number[], size: number) => {
      const blob = new Blob([new Uint8Array(head)])
      Object.defineProperty(blob, "size", { value: size })
      return blob
    }
    await expect(
      openImportFile(sized([0x50, 0x4b, 3, 4], 501 * 1024 * 1024))
    ).rejects.toMatchObject({ code: "too_large" })
    await expect(
      openImportFile(sized([0x5b], 1025 * 1024 * 1024))
    ).rejects.toMatchObject({ code: "too_large" })
  })
})
