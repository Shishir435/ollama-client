import { exportDB } from "dexie-export-import"
import JSZip from "jszip"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { backupService } from "../backup-service"
import { vectorDb } from "../embeddings/db"
import {
  createKnowledgeSet,
  knowledgeDb,
  listKnowledgeSets
} from "../knowledge/knowledge-sets"
import { PersistenceError } from "../persistence/errors"
import { importDatabaseBytes } from "../sqlite/db"

vi.mock("../sqlite/db", () => ({
  exportPersistedDatabaseBytes: vi
    .fn()
    .mockResolvedValue(new Uint8Array([1, 2, 3])),
  flushSave: vi.fn().mockResolvedValue(undefined),
  importDatabaseBytes: vi.fn().mockResolvedValue(undefined)
}))
vi.mock("../migration/vector-format-migration", () => ({
  resetVectorFormatMigration: vi.fn().mockResolvedValue(undefined)
}))

/** A backup file of these two databases, as an earlier version wrote them. */
const archive = async (edit: {
  knowledge?: (text: string) => string
  vectors?: (text: string) => string
}): Promise<File> => {
  const same = (text: string) => text
  const zip = new JSZip()
  zip.file("manifest.json", JSON.stringify({ version: 1 }))
  zip.file("database.sqlite", new Uint8Array([1, 2, 3]))
  const knowledge = await (await exportDB(knowledgeDb)).text()
  const vectors = await (await exportDB(vectorDb)).text()
  zip.file("knowledge-db.json", (edit.knowledge ?? same)(knowledge))
  zip.file("vector-db.json", (edit.vectors ?? same)(vectors))
  return new File([await zip.generateAsync({ type: "arraybuffer" })], "b.zip")
}

const edited =
  (change: (data: any) => void) =>
  (text: string): string => {
    const value = JSON.parse(text)
    change(value.data)
    return JSON.stringify(value)
  }

const addVector = (type: "chat" | "file") =>
  vectorDb.vectors.add({
    content: `${type} text`,
    embedding: [1, 0],
    metadata: { source: "s", type, timestamp: 1, title: "t" }
  } as never)

describe("restoring the search databases of a backup", () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    browser.runtime.sendMessage = vi.fn().mockResolvedValue({ success: true })
    await Promise.all([
      vectorDb.open(),
      knowledgeDb.open(),
      vectorDb.vectors.clear(),
      vectorDb.vectorStats.clear(),
      knowledgeDb.knowledgeSets.clear()
    ])
  })

  it("restores a knowledge set the user created", async () => {
    await createKnowledgeSet({ name: "Contracts" })
    const file = await archive({})
    await knowledgeDb.knowledgeSets.clear()
    const result = await backupService.importAll(file)
    expect(result.dexie.knowledgeDb).toEqual({ ok: true })
    expect((await listKnowledgeSets()).map(({ name }) => name)).toContain(
      "Contracts"
    )
  })

  it("restores one saved with an undefined description, as 0.16.1 wrote it", async () => {
    const set = await createKnowledgeSet({ name: "Contracts" })
    await knowledgeDb.knowledgeSets.put({ ...set, description: undefined })
    const file = await archive({})
    const zip = await JSZip.loadAsync(file)
    expect(await zip.file("knowledge-db.json")?.async("string")).toContain(
      '"undef"'
    )
    await knowledgeDb.knowledgeSets.clear()
    expect((await backupService.importAll(file)).dexie.knowledgeDb).toEqual({
      ok: true
    })
  })

  it("still refuses rows that are not knowledge sets", async () => {
    await createKnowledgeSet({ name: "Contracts" })
    const result = await backupService.importAll(
      await archive({
        knowledge: edited((data) => {
          data.data.find(
            (table: any) => table.tableName === "knowledgeSets"
          ).rows[0].name = 5
        })
      })
    )
    expect(result.dexie.knowledgeDb.ok).toBe(false)
  })

  it("restores vectors saved by an earlier version and counts them again", async () => {
    await addVector("file")
    const file = await archive({
      vectors: edited((data) => {
        data.databaseVersion = 4
        const kept = (row: any) =>
          !["vectorStats", "embeddingRebuild"].includes(
            row.tableName ?? row.name
          )
        data.tables = data.tables.filter(kept)
        data.data = data.data.filter(kept)
      })
    })
    await vectorDb.vectors.clear()
    const result = await backupService.importAll(file)
    expect(result.dexie.vectorDb).toEqual({ ok: true })
    expect((await vectorDb.vectorStats.toArray())[0]).toMatchObject({
      totalVectors: 1,
      byType: { file: 1 }
    })
  })

  it("drops the vectors of the replaced chats when theirs cannot be read", async () => {
    await addVector("chat")
    await addVector("file")
    const result = await backupService.importAll(
      await archive({
        vectors: edited((data) => {
          data.databaseVersion = 99
        })
      })
    )
    expect(result.dexie.vectorDb.ok).toBe(false)
    expect(
      (await vectorDb.vectors.toArray()).map(({ metadata }) => metadata.type)
    ).toEqual(["file"])
  })

  it("holds answers back for as long as the chats are being replaced", async () => {
    const order: string[] = []
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      async (message: any) => {
        if (message.type === "app-pause-turns")
          order.push(message.payload.paused ? "paused" : "resumed")
      }
    )
    vi.mocked(importDatabaseBytes).mockImplementationOnce(async () => {
      order.push("replaced")
    })
    await backupService.importAll(await archive({}))
    expect(order).toEqual(["paused", "replaced", "resumed"])
  })

  it.each([
    ["replaced", undefined, true],
    [
      "put back after a failure",
      new PersistenceError({ op: "importDb", reason: "owner-error" }),
      false
    ],
    [
      "of unknown state after a lost reply",
      new PersistenceError({ op: "importDb", reason: "timeout" }),
      true
    ]
  ])(
    "tells waiting answers about chats %s",
    async (_name, error, rowsReplaced) => {
      vi.mocked(importDatabaseBytes).mockImplementationOnce(async () => {
        if (error) throw error
      })
      await backupService.importAll(await archive({}))
      expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: "app-pause-turns",
        payload: { paused: false, rowsReplaced }
      })
    }
  )
})
