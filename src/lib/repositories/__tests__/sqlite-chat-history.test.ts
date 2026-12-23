import { beforeEach, describe, expect, it, vi } from "vitest"

// Mock the db module so we can capture SQL strings + bindings without
// booting the SQLite engine for every test.
vi.mock("@/lib/sqlite/db", () => {
  const query = vi.fn()
  const run = vi.fn()
  const runWithMeta = vi.fn(async (sql: string, bind?: unknown[]) => {
    await run(sql, bind)
    const rows = (await query("SELECT last_insert_rowid() AS id")) as Array<{
      id?: number
    }>
    return { lastInsertRowid: Number(rows?.[0]?.id ?? 0), changes: 1 }
  })
  return {
    query,
    run,
    // The facade helper mirrors the legacy composition so existing
    // assertions on run("BEGIN IMMEDIATE")/COMMIT/ROLLBACK keep holding.
    withTransaction: vi.fn(
      async (
        work: (transaction: {
          query: typeof query
          run: typeof run
          runWithMeta: typeof runWithMeta
        }) => Promise<void>
      ) => {
        await run("BEGIN IMMEDIATE")
        try {
          await work({ query, run, runWithMeta })
          await run("COMMIT")
        } catch (error) {
          await run("ROLLBACK")
          throw error
        }
      }
    ),
    // Legacy-equivalent composition: execute the statement, then read the
    // rowid through the mocked query so per-test row fixtures apply.
    runWithMeta,
    flushSave: vi.fn().mockResolvedValue(undefined),
    resetSQLiteDatabase: vi.fn().mockResolvedValue(undefined)
  }
})

import { PERSISTENCE_LIMITS } from "@/lib/persistence/protocol"
import { query, resetSQLiteDatabase, run } from "@/lib/sqlite/db"
import * as repo from "../sqlite-chat-history"

const mockedQuery = vi.mocked(query)
const mockedRun = vi.mocked(run)
const mockedReset = vi.mocked(resetSQLiteDatabase)

beforeEach(() => {
  mockedQuery.mockReset().mockResolvedValue([])
  mockedRun.mockReset()
  mockedReset.mockReset()
})

describe("sessions", () => {
  it("getAllSessionsOrderedByRecency runs the ORDER BY updatedAt query", async () => {
    mockedQuery.mockResolvedValueOnce([
      {
        id: "s1",
        title: "T",
        modelId: "m",
        currentLeafId: 5,
        createdAt: 1,
        updatedAt: 2
      }
    ])
    const result = await repo.getAllSessionsOrderedByRecency()
    expect(mockedQuery).toHaveBeenCalledWith(
      "SELECT * FROM sessions ORDER BY updatedAt DESC"
    )
    expect(result).toEqual([
      {
        id: "s1",
        title: "T",
        modelId: "m",
        currentLeafId: 5,
        createdAt: 1,
        updatedAt: 2,
        pinned: false,
        messages: []
      }
    ])
  })

  it("getSession returns undefined for an empty result", async () => {
    mockedQuery.mockResolvedValueOnce([])
    expect(await repo.getSession("nope")).toBeUndefined()
  })

  it("parses persisted session tags", async () => {
    mockedQuery.mockResolvedValueOnce([
      {
        id: "tagged",
        title: "Tagged",
        createdAt: 1,
        updatedAt: 2,
        tags: '["work","research"]'
      }
    ])

    await expect(repo.getSession("tagged")).resolves.toMatchObject({
      tags: ["work", "research"]
    })
  })

  it("getLatestSession runs LIMIT 1 query", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getLatestSession()
    expect(mockedQuery).toHaveBeenCalledWith(
      "SELECT * FROM sessions ORDER BY createdAt DESC LIMIT 1"
    )
  })

  it("addSession runs INSERT with the session payload", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    const result = await repo.addSession({
      id: "s9",
      title: "Hi",
      modelId: "m",
      currentLeafId: 4,
      createdAt: 100,
      updatedAt: 200,
      messages: []
    })
    expect(result).toBe("s9")
    expect(mockedRun).toHaveBeenCalledTimes(1)
    const [sql, params] = mockedRun.mock.calls[0]
    expect(sql).toContain("INSERT INTO sessions")
    expect(params).toEqual([
      "s9",
      "Hi",
      "m",
      4,
      100,
      200,
      0,
      null,
      null,
      null,
      null,
      null
    ])
  })

  it("bulkPutSessions runs INSERT OR REPLACE for each row", async () => {
    mockedRun.mockResolvedValue(undefined)
    await repo.bulkPutSessions([
      {
        id: "a",
        title: "A",
        createdAt: 1,
        updatedAt: 1,
        messages: []
      },
      {
        id: "b",
        title: "B",
        createdAt: 2,
        updatedAt: 2,
        messages: []
      }
    ])
    expect(mockedRun).toHaveBeenCalledTimes(2)
    for (const call of mockedRun.mock.calls) {
      expect(call[0]).toContain("INSERT OR REPLACE INTO sessions")
    }
  })

  it("bulkPutSessions persists imported messages and image files with fresh ids", async () => {
    mockedRun.mockResolvedValue(undefined)
    // Every insertImportedMessage reads last_insert_rowid for the new id.
    mockedQuery.mockResolvedValue([{ id: 10 }])
    await repo.bulkPutSessions([
      {
        id: "s-img",
        title: "Images",
        createdAt: 1,
        updatedAt: 1,
        messages: [
          {
            id: 99,
            role: "user",
            content: "see image",
            timestamp: 100,
            images: [
              {
                imageId: "img-1",
                fileName: "photo.png",
                mimeType: "image/png",
                size: 3,
                base64: "AQID"
              }
            ]
          }
        ]
      }
    ])

    expect(mockedRun.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN IMMEDIATE",
      expect.stringContaining("INSERT OR REPLACE INTO sessions"),
      "DELETE FROM files WHERE sessionId = ?",
      "DELETE FROM agent_runs WHERE sessionId = ?",
      "DELETE FROM messages WHERE sessionId = ?",
      expect.stringContaining("INSERT INTO messages"),
      expect.stringContaining("INSERT INTO files"),
      "UPDATE sessions SET currentLeafId = ? WHERE id = ?",
      "COMMIT"
    ])

    // The exported id (99) must NOT be reused: no OR REPLACE, and the id is not
    // in the message insert params — it gets a fresh autoincrement id instead.
    const msgInsert = mockedRun.mock.calls[5]
    expect(msgInsert[0]).not.toContain("OR REPLACE")
    expect(msgInsert[1]).not.toContain(99)
    expect(msgInsert[1]?.slice(0, 4)).toEqual([
      "s-img",
      "user",
      "see image",
      null
    ])
    // Files are keyed to the new message id (10) from last_insert_rowid.
    const fileInsert = mockedRun.mock.calls[6]
    expect(fileInsert[1]?.slice(0, 4)).toEqual([
      "img-1",
      "s-img",
      10,
      "image/png"
    ])
  })

  it("bulkPutSessions remaps parentId links to the freshly-allocated ids", async () => {
    mockedRun.mockResolvedValue(undefined)
    // Read the old ids to fence, then allocate the imported parent and child.
    mockedQuery
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 100 }])
      .mockResolvedValueOnce([{ id: 101 }])

    await repo.bulkPutSessions([
      {
        id: "s-tree",
        title: "Tree",
        createdAt: 1,
        updatedAt: 1,
        currentLeafId: 2,
        messages: [
          { id: 1, role: "user", content: "q", timestamp: 1 },
          { id: 2, role: "assistant", content: "a", timestamp: 2, parentId: 1 }
        ]
      }
    ])

    const updates = mockedRun.mock.calls.filter(([sql]) =>
      String(sql).startsWith("UPDATE messages SET parentId")
    )
    // Child's old parentId (1) is remapped to the parent's new id (100), and
    // the update targets the child's new id (101).
    expect(updates).toHaveLength(1)
    expect(updates[0][1]).toEqual([100, 101])

    // Session's currentLeafId (old 2) is remapped to the new id (101).
    const leafUpdate = mockedRun.mock.calls.find(
      ([sql]) => sql === "UPDATE sessions SET currentLeafId = ? WHERE id = ?"
    )
    expect(leafUpdate?.[1]).toEqual([101, "s-tree"])
  })

  it("bulkPutSessions rolls back imported message insert on failure", async () => {
    const importError = new Error("quota exceeded")
    mockedQuery.mockResolvedValue([{ id: 10 }])
    mockedRun.mockImplementation(async (sql) => {
      if (String(sql).includes("INSERT INTO messages")) {
        throw importError
      }
    })

    await expect(
      repo.bulkPutSessions([
        {
          id: "s-fail",
          title: "Fail",
          createdAt: 1,
          updatedAt: 1,
          messages: [
            {
              id: 11,
              role: "user",
              content: "boom",
              timestamp: 100
            }
          ]
        }
      ])
    ).rejects.toThrow("quota exceeded")

    expect(mockedRun.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN IMMEDIATE",
      expect.stringContaining("INSERT OR REPLACE INTO sessions"),
      "DELETE FROM files WHERE sessionId = ?",
      "DELETE FROM agent_runs WHERE sessionId = ?",
      "DELETE FROM messages WHERE sessionId = ?",
      expect.stringContaining("INSERT INTO messages"),
      "ROLLBACK"
    ])
  })

  it("updateSession builds a partial UPDATE only for present fields", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    await repo.updateSession("s1", { title: "renamed", updatedAt: 123 })
    const [sql, params] = mockedRun.mock.calls[0]
    expect(sql).toBe(
      "UPDATE sessions SET title = ?, updatedAt = ? WHERE id = ?"
    )
    expect(params).toEqual(["renamed", 123, "s1"])
  })

  it("updateSession is a no-op when no recognized fields are present", async () => {
    const count = await repo.updateSession("s1", {})
    expect(count).toBe(0)
    expect(mockedRun).not.toHaveBeenCalled()
  })

  it("deleteSessionRow runs a DELETE on sessions", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    await repo.deleteSessionRow("s1")
    expect(mockedRun).toHaveBeenCalledWith(
      "DELETE FROM sessions WHERE id = ?",
      ["s1"]
    )
  })
})

describe("messages", () => {
  it("messageFromRow normalizes display and opaque replay state", async () => {
    mockedQuery.mockResolvedValueOnce([
      {
        id: 1,
        sessionId: "s1",
        role: "assistant",
        content: "Hi",
        model: "m",
        timestamp: 5,
        parentId: null,
        done: 0,
        metrics: '{"prompt_eval_count":3}',
        thinking: "reasoning...",
        error:
          '{"status":500,"kind":"provider","providerName":"Ollama","model":"m","baseUrl":"http://localhost:11434"}',
        replayArtifact:
          '{"version":1,"wire":"openai","providerId":"openrouter","model":"m","blocks":[{"type":"reasoning.encrypted","data":"opaque"}]}'
      }
    ])
    const [msg] = await repo.getAllMessages()
    expect(msg.done).toBe(false)
    expect(msg.parentId).toBeUndefined()
    expect(msg.metrics).toEqual({ prompt_eval_count: 3 })
    expect(msg.thinking).toBe("reasoning...")
    expect(msg.error).toMatchObject({
      status: 500,
      providerName: "Ollama",
      model: "m",
      baseUrl: "http://localhost:11434"
    })
    expect(msg.replayArtifact?.blocks).toEqual([
      { type: "reasoning.encrypted", data: "opaque" }
    ])
  })

  it("messageFromRow preserves persisted web-search tool sources", async () => {
    mockedQuery.mockResolvedValueOnce([
      {
        id: 1,
        sessionId: "s1",
        role: "assistant",
        content: "Answer with citations",
        model: "m",
        timestamp: 5,
        parentId: null,
        done: 1,
        metrics: JSON.stringify({
          toolRuns: [
            {
              toolId: "web_search",
              label: "web_search",
              category: "web",
              status: "done",
              startedAt: 1,
              completedAt: 2,
              sources: [
                {
                  id: "call-1:web-0",
                  title: "Example",
                  url: "https://example.com",
                  excerpt: "snippet",
                  score: null,
                  used: true
                }
              ]
            }
          ]
        }),
        thinking: null
      }
    ])

    const [msg] = await repo.getAllMessages()

    expect(msg.metrics?.toolRuns?.[0]).toMatchObject({
      toolId: "web_search",
      status: "done",
      sources: [
        {
          id: "call-1:web-0",
          title: "Example",
          url: "https://example.com",
          excerpt: "snippet",
          used: true
        }
      ]
    })
  })

  it("messageFromRow tolerates malformed JSON in metrics", async () => {
    mockedQuery.mockResolvedValueOnce([
      {
        id: 1,
        sessionId: "s1",
        role: "user",
        content: "Q",
        timestamp: 1,
        done: 1,
        metrics: "{not json"
      }
    ])
    const [msg] = await repo.getAllMessages()
    expect(msg.metrics).toBeUndefined()
  })

  it("countMessages reads the COUNT(*) result", async () => {
    mockedQuery.mockResolvedValueOnce([{ count: 7 }])
    expect(await repo.countMessages()).toBe(7)
  })

  it("getMessagesPaginated passes limit and offset", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getMessagesPaginated(20, 10)
    const [sql, params] = mockedQuery.mock.calls[0]
    expect(sql).toBe("SELECT * FROM messages ORDER BY id LIMIT ? OFFSET ?")
    expect(params).toEqual([10, 20])
  })

  it("getMessagesAfterId pages by the last id, not an offset", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getMessagesAfterId(40, 25)
    const [sql, params] = mockedQuery.mock.calls[0]
    expect(sql).toBe("SELECT * FROM messages WHERE id > ? ORDER BY id LIMIT ?")
    expect(params).toEqual([40, 25])
  })

  it("getMessagesByParents returns empty list without hitting the db when no ids given", async () => {
    expect(await repo.getMessagesByParents([])).toEqual([])
    expect(mockedQuery).not.toHaveBeenCalled()
  })

  it("getMessagesByParents builds an IN clause sized to the input", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getMessagesByParents([1, 2, 3])
    const [sql, params] = mockedQuery.mock.calls[0]
    expect(sql).toBe("SELECT * FROM messages WHERE parentId IN (?, ?, ?)")
    expect(params).toEqual([1, 2, 3])
  })

  it("getMessageTreeBySession selects only the tree columns", async () => {
    mockedQuery.mockResolvedValueOnce([
      { id: 1, parentId: null, timestamp: 10, hidden: 0 },
      { id: 2, parentId: 1, timestamp: 20, hidden: 1 }
    ])
    const nodes = await repo.getMessageTreeBySession("s1")
    const [sql, params] = mockedQuery.mock.calls[0]
    /** A derived flag, never the metrics body it is read from. */
    expect(sql).toBe(
      "SELECT id, parentId, timestamp, (CASE WHEN json_valid(metrics) THEN json_extract(metrics, '$.permissionNotice.resolvedAt') IS NOT NULL ELSE 0 END) AS hidden FROM messages WHERE sessionId = ? ORDER BY timestamp ASC"
    )
    expect(params).toEqual(["s1"])
    expect(nodes).toEqual([
      { id: 1, parentId: undefined, timestamp: 10, hidden: false },
      { id: 2, parentId: 1, timestamp: 20, hidden: true }
    ])
  })

  it("getMessageTreeBySession raises when a tree row does not decode", async () => {
    mockedQuery.mockResolvedValueOnce([
      { id: 1, parentId: null, timestamp: 10 },
      // A half-applied migration or a foreign writer can leave this shape.
      // Returning the rest would be a wrong tree, not a smaller one.
      { id: null, parentId: 1, timestamp: 20 },
      { id: 3, parentId: 1, timestamp: 30 }
    ])

    await expect(repo.getMessageTreeBySession("s1")).rejects.toThrow(
      /did not decode/
    )
  })

  it("getMessageTreeBySession raises on a non-numeric timestamp", async () => {
    mockedQuery.mockResolvedValueOnce([
      { id: 1, parentId: null, timestamp: "10" },
      { id: 2, parentId: 1, timestamp: 20 }
    ])

    await expect(repo.getMessageTreeBySession("s1")).rejects.toThrow(
      /did not decode/
    )
  })

  it("getMessageTreeBySession reports the unreadable count without row content", async () => {
    mockedQuery.mockResolvedValueOnce([
      { id: 1, parentId: null, timestamp: 10 },
      { id: null, parentId: 1, timestamp: 20 }
    ])

    await expect(repo.getMessageTreeBySession("s1")).rejects.toThrow(
      "Message tree for a session did not decode: 1 of 2 rows unreadable"
    )
  })

  it("getMessagesByIds returns [] for empty ids without hitting the db", async () => {
    expect(await repo.getMessagesByIds([])).toEqual([])
    expect(mockedQuery).not.toHaveBeenCalled()
  })

  it("getMessagesByIds builds an IN clause sized to the input", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getMessagesByIds([3, "4"])
    const [sql, params] = mockedQuery.mock.calls[0]
    expect(sql).toBe("SELECT * FROM messages WHERE id IN (?, ?)")
    expect(params).toEqual([3, 4])
  })

  it("getRootMessagesForSession filters parentId IS NULL", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getRootMessagesForSession("s1")
    const [sql] = mockedQuery.mock.calls[0]
    expect(sql).toBe(
      "SELECT * FROM messages WHERE sessionId = ? AND parentId IS NULL"
    )
  })

  it("addMessage INSERTs and reads last_insert_rowid", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    mockedQuery.mockResolvedValueOnce([{ id: 42 }])
    const id = await repo.addMessage({
      sessionId: "s1",
      role: "user",
      content: "Hi",
      timestamp: 100,
      done: true
    })
    expect(id).toBe(42)
    const [insertSql, insertParams] = mockedRun.mock.calls[0]
    expect(insertSql).toContain("INSERT INTO messages")
    expect(insertParams).toEqual([
      "s1",
      "user",
      "Hi",
      null,
      100,
      null,
      1,
      null,
      null,
      null,
      null,
      // updatedAt seeded to the creation timestamp
      100,
      // no Agent run produced this message
      null
    ])
  })

  it("atomically repairs a missing session and appends its message", async () => {
    mockedQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 43 }])
    mockedRun.mockResolvedValue(undefined)

    const id = await repo.appendMessage(
      {
        sessionId: "repaired",
        role: "user",
        content: "Hi",
        timestamp: 100
      },
      [],
      {
        id: "repaired",
        title: "Recovered",
        createdAt: 1,
        updatedAt: 1,
        messages: []
      }
    )

    expect(id).toBe(43)
    expect(mockedRun.mock.calls.map(([sql]) => sql)).toEqual(
      expect.arrayContaining([
        "BEGIN IMMEDIATE",
        expect.stringContaining("INSERT OR REPLACE INTO sessions"),
        expect.stringContaining("INSERT INTO messages"),
        expect.stringContaining("UPDATE sessions SET"),
        "COMMIT"
      ])
    )
  })

  it("rolls back the append when a file write fails", async () => {
    mockedQuery
      .mockResolvedValueOnce([{ id: "s1" }])
      .mockResolvedValueOnce([{ id: 44 }])
    mockedRun.mockImplementation(async (sql) => {
      if (sql.includes("INSERT INTO files")) throw new Error("file failed")
    })

    await expect(
      repo.appendMessage(
        {
          sessionId: "s1",
          role: "user",
          content: "Hi",
          timestamp: 100
        },
        [
          {
            fileId: "f1",
            sessionId: "s1",
            fileType: "text/plain",
            fileName: "a.txt",
            fileSize: 1,
            processedAt: 100
          }
        ]
      )
    ).rejects.toThrow("file failed")

    expect(mockedRun).toHaveBeenLastCalledWith("ROLLBACK")
    expect(mockedRun.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(false)
  })

  it("updateMessage stringifies metrics and encodes done as 0/1", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    await repo.updateMessage(5, { metrics: { eval_count: 1 }, done: false })
    const [sql, params] = mockedRun.mock.calls[0]
    expect(sql).toBe(
      "UPDATE messages SET done = ?, metrics = ?, updatedAt = ? WHERE id = ?"
    )
    expect(params).toEqual([0, '{"eval_count":1}', expect.any(Number), 5])
  })

  it("updateMessage serializes provider replay state separately", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    await repo.updateMessage(5, {
      replayArtifact: {
        version: 1,
        wire: "openai",
        providerId: "openrouter",
        model: "m",
        blocks: [{ type: "reasoning.encrypted", data: "opaque" }]
      }
    })
    const [sql, params] = mockedRun.mock.calls[0]
    expect(sql).toBe(
      "UPDATE messages SET replayArtifact = ?, updatedAt = ? WHERE id = ?"
    )
    expect(JSON.parse(String(params?.[0]))).toMatchObject({
      providerId: "openrouter",
      blocks: [{ type: "reasoning.encrypted", data: "opaque" }]
    })
  })

  it("updateMessage persists safe provider error context", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    await repo.updateMessage(5, {
      error: {
        status: 500,
        kind: "provider",
        providerName: "Ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434"
      }
    })
    const [sql, params] = mockedRun.mock.calls[0]
    expect(sql).toBe(
      "UPDATE messages SET error = ?, updatedAt = ? WHERE id = ?"
    )
    expect(JSON.parse(String(params?.[0]))).toMatchObject({
      providerName: "Ollama",
      model: "llama3.2",
      baseUrl: "http://localhost:11434"
    })
  })

  it("updateMessage with empty updates returns 0 and does not run SQL", async () => {
    const result = await repo.updateMessage(5, {})
    expect(result).toBe(0)
    expect(mockedRun).not.toHaveBeenCalled()
  })

  it("updates an assistant snapshot and replaces only its image rows atomically", async () => {
    mockedQuery.mockResolvedValueOnce([{ sessionId: "s1" }])

    await repo.updateMessageWithImages(5, { content: "", done: true }, [
      {
        imageId: "generated-1",
        fileName: "generated-image-1.png",
        mimeType: "image/png",
        size: 6,
        base64: "iVBORw0K",
        origin: "model-generated"
      }
    ])

    expect(mockedRun.mock.calls[0]?.[0]).toBe("BEGIN IMMEDIATE")
    expect(mockedRun.mock.calls[1]?.[0]).toContain("UPDATE messages SET")
    expect(mockedRun.mock.calls[2]?.[0]).toContain("UPDATE files SET data")
    expect(mockedRun.mock.calls[3]).toEqual([
      "DELETE FROM files WHERE messageId = ? AND fileType LIKE 'image/%'",
      [5]
    ])
    expect(mockedRun.mock.calls[4]?.[0]).toContain("INSERT INTO files")
    expect(mockedRun.mock.calls[4]?.[1]).toEqual(
      expect.arrayContaining(["generated-1", "s1", 5, "image/png"])
    )
    expect(mockedRun.mock.calls[5]?.[0]).toBe("COMMIT")
  })

  it("leaves image rows alone when the image list has not changed", async () => {
    mockedQuery
      .mockResolvedValueOnce([{ sessionId: "s1" }])
      .mockResolvedValueOnce([
        {
          fileId: "generated-1",
          fileName: "generated-image-1.png",
          fileType: "image/png",
          fileSize: 6
        }
      ])

    const updated = await repo.updateMessageWithImages(
      5,
      { content: "partial", done: false },
      [
        {
          imageId: "generated-1",
          fileName: "generated-image-1.png",
          mimeType: "image/png",
          size: 6,
          base64: "iVBORw0K",
          origin: "model-generated"
        }
      ]
    )

    expect(updated).toBeGreaterThanOrEqual(0)
    const statements = mockedRun.mock.calls.map(([sql]) => sql)
    expect(statements.some((sql) => sql.includes("UPDATE messages"))).toBe(true)
    expect(statements.some((sql) => sql.includes("DELETE FROM files"))).toBe(
      false
    )
    expect(statements.some((sql) => sql.includes("INSERT INTO files"))).toBe(
      false
    )
  })

  it("rewrites image rows when an image is added or removed", async () => {
    mockedQuery
      .mockResolvedValueOnce([{ sessionId: "s1" }])
      .mockResolvedValueOnce([
        {
          fileId: "generated-1",
          fileName: "generated-image-1.png",
          fileType: "image/png",
          fileSize: 6
        }
      ])

    await repo.updateMessageWithImages(5, { done: true }, [])

    const statements = mockedRun.mock.calls.map(([sql]) => sql)
    expect(statements.some((sql) => sql.includes("DELETE FROM files"))).toBe(
      true
    )
    expect(statements.some((sql) => sql.includes("INSERT INTO files"))).toBe(
      false
    )
  })

  describe("same-length image changes", () => {
    const stored = (fileId: string, size = 6) => ({
      fileId,
      fileName: `${fileId}.png`,
      fileType: "image/png",
      fileSize: size
    })
    const image = (imageId: string, size = 6) => ({
      imageId,
      fileName: `${imageId}.png`,
      mimeType: "image/png",
      size,
      base64: "iVBORw0K",
      origin: "model-generated" as const
    })
    const rewritten = () =>
      mockedRun.mock.calls.some(([sql]) => sql.includes("DELETE FROM files")) &&
      mockedRun.mock.calls.some(([sql]) => sql.includes("INSERT INTO files"))

    it.each([
      ["a replaced image id", [stored("a")], [image("b")]],
      ["a changed size", [stored("a", 6)], [image("a", 9)]],
      ["a reordered list", [stored("a"), stored("b")], [image("b"), image("a")]]
    ])("rewrites the rows for %s", async (_name, rows, images) => {
      mockedQuery
        .mockResolvedValueOnce([{ sessionId: "s1" }])
        .mockResolvedValueOnce(rows)

      await repo.updateMessageWithImages(5, { done: true }, images)

      expect(rewritten()).toBe(true)
    })

    it("rewrites the rows for a changed name or type", async () => {
      mockedQuery
        .mockResolvedValueOnce([{ sessionId: "s1" }])
        .mockResolvedValueOnce([{ ...stored("a"), fileType: "image/jpeg" }])

      await repo.updateMessageWithImages(5, { done: true }, [image("a")])

      expect(rewritten()).toBe(true)
    })
  })

  it("reads file metadata without selecting the blob column", async () => {
    mockedQuery.mockResolvedValueOnce([
      {
        id: 7,
        fileId: "image-1",
        sessionId: "s1",
        messageId: 5,
        fileType: "image/png",
        fileName: "a.png",
        fileSize: 3,
        processedAt: 1
      }
    ])

    const files = await repo.getFileMetadataByMessageIds([5])

    expect(String(mockedQuery.mock.calls[0]?.[0])).not.toMatch(/\bdata\b/)
    expect(files[0]).toMatchObject({ id: 7, fileId: "image-1", fileSize: 3 })
    expect(files[0]?.data).toBeUndefined()
  })

  it("reads bytes by row id and leaves a missing row out", async () => {
    mockedQuery.mockResolvedValueOnce([
      { id: 7, fileId: "image-7", data: new Uint8Array([1, 2, 3]) }
    ])

    const bytes = await repo.getFileDataByRowIds([7, 8, 7])

    expect(mockedQuery.mock.calls[0]?.[1]).toEqual([7, 8])
    expect(bytes.get(7)?.fileId).toBe("image-7")
    expect([...(bytes.get(7)?.data ?? [])]).toEqual([1, 2, 3])
    expect(bytes.has(8)).toBe(false)
  })

  it("refuses to persist an image whose bytes were never loaded", async () => {
    await expect(
      repo.updateMessageWithImages(5, { done: true }, [
        {
          id: 7,
          imageId: "image-1",
          fileName: "a.png",
          mimeType: "image/png",
          size: 3,
          base64: ""
        }
      ])
    ).rejects.toThrow(/not loaded/)
    expect(mockedRun).not.toHaveBeenCalled()
  })

  it("deletes a message subtree, its files, and an affected leaf in one transaction", async () => {
    mockedQuery
      .mockResolvedValueOnce([{ sessionId: "s1", parentId: 9 }])
      .mockResolvedValueOnce([{ id: 10 }, { id: 11 }, { id: 12 }])
      .mockResolvedValueOnce([{ currentLeafId: 12 }])

    const result = await repo.deleteMessageSubtree(10)

    expect(result).toEqual({
      sessionId: "s1",
      messageIds: [10, 11, 12],
      repairedLeaf: true,
      replacementLeafId: 9
    })
    expect(mockedQuery.mock.calls[0]).toEqual([
      "SELECT sessionId, parentId FROM messages WHERE id = ?",
      [10]
    ])
    expect(mockedQuery.mock.calls[1]?.[0]).toContain(
      "WITH RECURSIVE descendants"
    )
    expect(mockedQuery.mock.calls[1]?.[1]).toEqual([10, "s1", "s1"])
    expect(mockedRun.mock.calls).toEqual([
      ["BEGIN IMMEDIATE"],
      ["UPDATE sessions SET currentLeafId = ? WHERE id = ?", [9, "s1"]],
      [expect.stringContaining("INSERT OR IGNORE"), [10, expect.any(Number)]],
      [expect.stringContaining("INSERT OR IGNORE"), [11, expect.any(Number)]],
      [expect.stringContaining("INSERT OR IGNORE"), [12, expect.any(Number)]],
      [expect.stringContaining("UPDATE files SET data"), ["s1", "[10,11,12]"]],
      ["DELETE FROM files WHERE messageId IN (?, ?, ?)", [10, 11, 12]],
      [expect.stringContaining("DELETE FROM agent_runs"), [10, 11, 12]],
      ["DELETE FROM messages WHERE id IN (?, ?, ?)", [10, 11, 12]],
      ["COMMIT"]
    ])
  })

  it("leaves the session leaf unchanged when deleting an inactive branch", async () => {
    mockedQuery
      .mockResolvedValueOnce([{ sessionId: "s1", parentId: null }])
      .mockResolvedValueOnce([{ id: 10 }, { id: 11 }])
      .mockResolvedValueOnce([{ currentLeafId: 20 }])

    const result = await repo.deleteMessageSubtree(10)

    expect(result).toEqual({
      sessionId: "s1",
      messageIds: [10, 11],
      repairedLeaf: false
    })
    expect(mockedRun.mock.calls).toEqual([
      ["BEGIN IMMEDIATE"],
      [expect.stringContaining("INSERT OR IGNORE"), [10, expect.any(Number)]],
      [expect.stringContaining("INSERT OR IGNORE"), [11, expect.any(Number)]],
      [expect.stringContaining("UPDATE files SET data"), ["s1", "[10,11]"]],
      ["DELETE FROM files WHERE messageId IN (?, ?)", [10, 11]],
      [expect.stringContaining("DELETE FROM agent_runs"), [10, 11]],
      ["DELETE FROM messages WHERE id IN (?, ?)", [10, 11]],
      ["COMMIT"]
    ])
  })

  it("batches oversized subtree deletes inside the same transaction", async () => {
    const messageIds = Array.from(
      { length: PERSISTENCE_LIMITS.bindValues + 1 },
      (_, index) => index + 1
    )
    mockedQuery
      .mockResolvedValueOnce([{ sessionId: "s1", parentId: null }])
      .mockResolvedValueOnce(messageIds.map((id) => ({ id })))
      .mockResolvedValueOnce([{ currentLeafId: null }])

    await repo.deleteMessageSubtree(1)

    const calls = mockedRun.mock.calls
    expect(calls[0]).toEqual(["BEGIN IMMEDIATE"])
    expect(calls.at(-1)).toEqual(["COMMIT"])
    const deleteCalls = calls.filter(([sql]) => sql.startsWith("DELETE FROM"))
    for (const table of ["files", "agent_runs", "messages"]) {
      const batches = deleteCalls.filter(([sql]) =>
        sql.startsWith("DELETE FROM " + table)
      )
      expect(batches.map(([, bind]) => bind?.length)).toEqual([
        PERSISTENCE_LIMITS.bindValues,
        1
      ])
    }
    expect(
      deleteCalls.every(
        ([, bind]) => (bind?.length ?? 0) <= PERSISTENCE_LIMITS.bindValues
      )
    ).toBe(true)
  }, 30_000)

  it("rolls back the whole subtree delete when a statement fails", async () => {
    mockedQuery
      .mockResolvedValueOnce([{ sessionId: "s1", parentId: 9 }])
      .mockResolvedValueOnce([{ id: 10 }, { id: 11 }])
      .mockResolvedValueOnce([{ currentLeafId: 11 }])
    mockedRun.mockImplementation(async (sql) => {
      if (sql.startsWith("DELETE FROM messages")) {
        throw new Error("delete failed")
      }
    })

    await expect(repo.deleteMessageSubtree(10)).rejects.toThrow("delete failed")
    expect(mockedRun.mock.calls.at(-1)).toEqual(["ROLLBACK"])
    expect(mockedRun).not.toHaveBeenCalledWith("COMMIT")
  })

  it("commits a no-op when the subtree root no longer exists", async () => {
    mockedQuery.mockResolvedValueOnce([])

    await expect(repo.deleteMessageSubtree(10)).resolves.toBeUndefined()
    expect(mockedRun.mock.calls).toEqual([["BEGIN IMMEDIATE"], ["COMMIT"]])
  })

  it("finalizeInterruptedMessages returns 0 and runs no UPDATE when none are in-flight", async () => {
    mockedQuery.mockResolvedValueOnce([])
    const fixed = await repo.finalizeInterruptedMessages()
    expect(fixed).toBe(0)
    expect(mockedRun).not.toHaveBeenCalled()
  })

  it("finalizeInterruptedMessages only selects done=0 rows stale past the window", async () => {
    mockedQuery.mockResolvedValueOnce([])
    const before = Date.now()
    await repo.finalizeInterruptedMessages(20_000)
    const after = Date.now()
    const [sql, params] = mockedQuery.mock.calls[0]
    expect(sql).toContain("done = 0")
    expect(sql).toContain("updatedAt IS NULL OR updatedAt <")
    // Background-owned durable turns resolve their own completion/recovery;
    // the generic orphan sweep must never race their assistant row.
    expect(sql).toContain("assistantMessageId FROM turn_runs")
    expect(sql).toContain(
      "status IN ('submitted', 'building_context', 'generating', 'cancelling')"
    )
    // Turns whose session has a live tool-loop checkpoint are excluded, so a
    // long tool-approval wait isn't finalized as interrupted.
    expect(sql).toContain("sessionId NOT IN")
    expect(sql).toContain("FROM tool_loop_runs")
    /**
     * Cutoff = now - staleMs, so a live turn touched within 20s is excluded.
     * "Now" is read inside the call, so it lies between the two readings
     * here; asserting it against `before` alone failed whenever the clock
     * ticked during the call.
     */
    const cutoff = params?.[0] as number
    expect(cutoff).toBeGreaterThanOrEqual(before - 20_000)
    expect(cutoff).toBeLessThanOrEqual(after - 20_000)
  })

  it("touchMessageActivity bumps only updatedAt for the given id", async () => {
    mockedRun.mockResolvedValueOnce(undefined)
    const before = Date.now()
    await repo.touchMessageActivity(42)
    const [sql, params] = mockedRun.mock.calls[0]
    expect(sql).toBe("UPDATE messages SET updatedAt = ? WHERE id = ?")
    expect(params?.[0] as number).toBeGreaterThanOrEqual(before)
    expect(params?.[1]).toBe(42)
  })

  it("finalizeInterruptedMessages marks orphans done and merges interrupted into metrics", async () => {
    mockedQuery.mockResolvedValueOnce([
      { id: 7, metrics: JSON.stringify({ ragQuery: "q" }) },
      { id: 9, metrics: null }
    ])
    const fixed = await repo.finalizeInterruptedMessages()
    expect(fixed).toBe(2)

    const first = mockedRun.mock.calls[0]
    expect(first[0]).toBe(
      "UPDATE messages SET done = 1, metrics = ? WHERE id = ?"
    )
    expect(JSON.parse(String(first[1]?.[0]))).toEqual({
      ragQuery: "q",
      interrupted: true
    })
    expect(first[1]?.[1]).toBe(7)

    const second = mockedRun.mock.calls[1]
    expect(JSON.parse(String(second[1]?.[0]))).toEqual({ interrupted: true })
    expect(second[1]?.[1]).toBe(9)
  })
})

describe("files", () => {
  it("getFilesByMessageIds returns [] for empty ids without db call", async () => {
    expect(await repo.getFilesByMessageIds([])).toEqual([])
    expect(mockedQuery).not.toHaveBeenCalled()
  })

  it("getFilesByMessageIds builds IN clause", async () => {
    mockedQuery.mockResolvedValueOnce([])
    await repo.getFilesByMessageIds([1, 2])
    const [sql, params] = mockedQuery.mock.calls[0]
    expect(sql).toContain("FROM files f WHERE f.messageId IN (?, ?)")
    expect(params).toEqual([1, 2])
  })

  it("bulkAddFiles passes Uint8Array data through, null when missing", async () => {
    mockedRun.mockResolvedValue(undefined)
    const blob = new Uint8Array([1, 2, 3])
    await repo.bulkAddFiles([
      {
        fileId: "a",
        sessionId: "s1",
        messageId: 1,
        fileType: "text",
        fileName: "a.txt",
        fileSize: 3,
        processedAt: 100,
        data: blob
      },
      {
        fileId: "b",
        sessionId: "s1",
        fileType: "text",
        fileName: "b.txt",
        fileSize: 0,
        processedAt: 200
      }
    ])
    expect(mockedRun).toHaveBeenCalledTimes(2)
    expect(mockedRun.mock.calls[0][1]?.at(-1)).toBe(blob)
    expect(mockedRun.mock.calls[1][1]?.at(-1)).toBeNull()
  })
})

describe("dropDatabase", () => {
  it("delegates to resetSQLiteDatabase", async () => {
    await repo.dropDatabase()
    expect(mockedReset).toHaveBeenCalledTimes(1)
  })
})
