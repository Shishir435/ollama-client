import { beforeEach, describe, expect, it, vi } from "vitest"
import chatgpt from "../../../../e2e/chromium/fixtures/chat-exports/chatgpt-conversations.json"
import openWebUi from "../../../../e2e/chromium/fixtures/chat-exports/open-webui.json"
import { type ChatFilePart, openImportFile } from "../open-file"
import { importChatExport, scanChatExport } from "../run-import"
import type { ImportedChat } from "../types"

const mocks = vi.hoisted(() => ({
  saved: new Map<string, unknown>(),
  add: vi.fn(),
  flushSave: vi.fn(async () => {})
}))
vi.mock("@/lib/sqlite/db", () => ({ flushSave: mocks.flushSave }))
vi.mock("@/lib/repositories/imported-chats", () => ({
  listSessionIds: async () => new Set(mocks.saved.keys()),
  addImportedChats: mocks.add
}))

const text = {
  untitled: "Untitled",
  placeholder: (kind: string) => `[no ${kind}]`
}
const partsOf = async (value: unknown): Promise<ChatFilePart[]> => {
  const opened = await openImportFile(
    new Blob([typeof value === "string" ? value : JSON.stringify(value)])
  )
  if (opened.kind !== "chats") throw new Error("a backup")
  return opened.parts
}
const options = () => ({ text, signal: new AbortController().signal })
const row = (id: string | undefined, question = "Hi") => ({
  id,
  title: `Chat ${id}`,
  chat: { messages: [{ role: "user", content: question }] }
})
const store = (chats: ImportedChat[]) => {
  const added = new Set<string>()
  for (const chat of chats)
    if (!mocks.saved.has(chat.id)) {
      mocks.saved.set(chat.id, chat)
      added.add(chat.id)
    }
  return added
}

beforeEach(() => {
  mocks.saved.clear()
  mocks.flushSave.mockClear()
  mocks.add.mockReset().mockImplementation(async (chats) => store(chats))
})

describe("scanChatExport", () => {
  it("says what each fixture holds and writes nothing", async () => {
    expect(await scanChatExport(await partsOf(openWebUi), options())).toEqual({
      source: "open-webui",
      chats: 2,
      messages: 8,
      duplicates: 0,
      skipped: { broken: 1, empty: 0, too_large: 0, not_chat: 0, not_saved: 0 },
      placeholders: { image: 0, file: 1, tool: 0, gpt: 0, other: 0 }
    })
    expect(
      await scanChatExport(await partsOf(chatgpt), options())
    ).toMatchObject({
      source: "chatgpt",
      chats: 2,
      messages: 7,
      skipped: { not_chat: 1 },
      placeholders: { image: 1, tool: 1 }
    })
    expect(mocks.add).not.toHaveBeenCalled()
  })

  it("counts a chat repeated in the file, or already here, once", async () => {
    const file = [row("a"), row("a", "changed"), row(undefined), row(undefined)]
    expect(await scanChatExport(await partsOf(file), options())).toMatchObject({
      chats: 2,
      duplicates: 2
    })
    await importChatExport(await partsOf(file), { ...options(), memory: false })
    expect(await scanChatExport(await partsOf(file), options())).toMatchObject({
      chats: 0,
      duplicates: 4
    })
  })

  it("goes on after chats that are broken, empty or not chats", async () => {
    const file = `[${JSON.stringify(row("a"))},{"chat":tru},7,{"id":"e","chat":{"history":{"messages":{},"currentId":null}}},${JSON.stringify(row("b"))},{"chat":`
    expect(await scanChatExport(await partsOf(file), options())).toMatchObject({
      chats: 2,
      skipped: { broken: 2, not_chat: 1, empty: 1 }
    })
  })

  it("refuses JSON from another program but not a cut-off export", async () => {
    await expect(
      scanChatExport(await partsOf({ name: "package" }), options())
    ).rejects.toMatchObject({ code: "unrecognized" })
    expect(
      await scanChatExport(await partsOf('[{"cha'), options())
    ).toMatchObject({ chats: 0, skipped: { broken: 1 } })
  })

  it("reads a list wrapped in an object", async () => {
    expect(
      await scanChatExport(await partsOf({ conversations: chatgpt }), options())
    ).toMatchObject({ source: "chatgpt", chats: 2 })
  })

  it("keeps chats without ids that differ only in thinking or branches", async () => {
    const chat = (thought: string, parentId: string) => ({
      history: {
        messages: {
          a: { id: "a", role: "user", content: "Hi" },
          b: { id: "b", parentId: "a", role: "assistant", content: "One" },
          c: {
            id: "c",
            parentId,
            role: "assistant",
            content: `<details type="reasoning">${thought}</details>Two`
          }
        }
      }
    })
    const file = [
      chat("first", "a"),
      chat("second", "a"),
      chat("first", "b"),
      chat("first", "a")
    ]
    expect(await scanChatExport(await partsOf(file), options())).toMatchObject({
      chats: 3,
      duplicates: 1
    })
  })

  it("tells chats without ids apart by title and creation date only", async () => {
    const chat = (
      title: string,
      created_at: number,
      more = {},
      leaf = "b"
    ) => ({
      title,
      created_at,
      ...more,
      chat: {
        history: {
          currentId: leaf,
          messages: {
            a: { id: "a", role: "user", content: "Hi" },
            b: { id: "b", parentId: "a", role: "assistant", content: "One" },
            c: { id: "c", parentId: "a", role: "assistant", content: "Two" }
          }
        }
      }
    })
    const file = [
      chat("Plan", 1_700_000_000),
      chat("Clone of Plan", 1_700_000_000),
      chat("Plan", 1_700_000_500),
      /** The first chat again, exported after use with another branch open. */
      chat("Plan", 1_700_000_000, { updated_at: 1_700_009_000 }, "c")
    ]
    expect(await scanChatExport(await partsOf(file), options())).toMatchObject({
      chats: 3,
      duplicates: 1
    })
  })

  it("does not mix up equal ids of the two apps", async () => {
    const both = [row("same"), { ...chatgpt[1], conversation_id: "same" }]
    expect(await scanChatExport(await partsOf(both), options())).toMatchObject({
      chats: 2,
      duplicates: 0
    })
  })
})

describe("importChatExport", () => {
  const run = async (
    value: unknown,
    more: Partial<Parameters<typeof importChatExport>[1]> = {}
  ) =>
    importChatExport(await partsOf(value), {
      ...options(),
      memory: false,
      ...more
    })

  it("adds what the scan found, then nothing the second time", async () => {
    const progress: number[] = []
    expect(
      await run(openWebUi, { onProgress: (value) => progress.push(value) })
    ).toMatchObject({ ended: "finished", chats: 2, messages: 8, duplicates: 0 })
    expect(progress.at(-1)).toBe(1)
    expect(await run(openWebUi)).toMatchObject({
      ended: "finished",
      chats: 0,
      duplicates: 2
    })
    expect(mocks.saved.size).toBe(2)
    for (const id of mocks.saved.keys())
      expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-/)
  })

  it("counts a chat repeated in the file once", async () => {
    const file = [row("a"), row("b"), row("a"), row("a")]
    const found = { chats: 2, messages: 2, duplicates: 2 }
    expect(await scanChatExport(await partsOf(file), options())).toMatchObject(
      found
    )
    expect(await run(file)).toMatchObject(found)
    expect(mocks.saved.size).toBe(2)
  })

  it("leaves out only the chat the database refuses", async () => {
    mocks.add.mockImplementation(async (chats: ImportedChat[]) => {
      if (chats.some(({ title }) => title === "Chat 3")) throw new Error("no")
      return store(chats)
    })
    const file = Array.from({ length: 10 }, (_, i) => row(String(i)))
    expect(await run(file)).toMatchObject({
      ended: "finished",
      chats: 9,
      skipped: { not_saved: 1 }
    })
  })

  it("stops early when the database refuses everything", async () => {
    mocks.add.mockRejectedValue(new Error("disk full"))
    const file = Array.from({ length: 500 }, (_, i) => row(String(i)))
    expect(await run(file)).toMatchObject({ ended: "failed", chats: 0 })
    expect(mocks.add.mock.calls.length).toBeLessThan(10)
  })

  it("keeps and counts what was added before a cancel", async () => {
    const controller = new AbortController()
    mocks.add.mockImplementation(async (chats: ImportedChat[]) => {
      controller.abort()
      return store(chats)
    })
    const file = Array.from({ length: 500 }, (_, i) => row(String(i)))
    const outcome = await run(file, { signal: controller.signal })
    expect(outcome.ended).toBe("cancelled")
    expect(outcome.chats).toBe(mocks.saved.size)
    expect(outcome.chats).toBeGreaterThan(0)
    expect(outcome.chats).toBeLessThan(500)
    expect(mocks.flushSave).toHaveBeenCalledOnce()
  })

  it("reads a 40 MB export holding only a chat at a time, without blocking", async () => {
    const filler = "word ".repeat(2000)
    const chat = (id: number) =>
      new TextEncoder().encode(
        `${id ? "," : "["}${JSON.stringify({
          id: `chat-${id}`,
          title: `Chat ${id}`,
          chat: {
            messages: Array.from({ length: 10 }, (_, i) => ({
              role: i % 2 ? "assistant" : "user",
              content: filler
            }))
          }
        })}`
      )
    const CHATS = 400
    let bytes = 0
    const part: ChatFilePart = async function* () {
      for (let id = 0; id < CHATS; id++) {
        const piece = chat(id)
        bytes += piece.byteLength
        yield { bytes: piece, fraction: id / CHATS }
      }
      yield { bytes: new TextEncoder().encode("]"), fraction: 1 }
    }
    let peakBatch = 0
    mocks.add.mockImplementation(async (chats: ImportedChat[]) => {
      peakBatch = Math.max(peakBatch, chats.length)
      return new Set(chats.map(({ id }) => id))
    })
    let longestBlock = 0
    let last = performance.now()
    const beat = setInterval(() => {
      longestBlock = Math.max(longestBlock, performance.now() - last)
      last = performance.now()
    }, 5)
    const outcome = await importChatExport([part], {
      ...options(),
      memory: false
    })
    clearInterval(beat)
    expect(bytes).toBeGreaterThan(40_000_000)
    expect(outcome).toMatchObject({
      ended: "finished",
      chats: CHATS,
      messages: CHATS * 10
    })
    expect(peakBatch).toBeLessThanOrEqual(50)
    expect(longestBlock).toBeLessThan(1000)
  }, 60_000)
})
