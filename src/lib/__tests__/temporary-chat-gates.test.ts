import { beforeEach, describe, expect, it, vi } from "vitest"
import { enqueueMessageIndexing } from "@/application/embeddings/message-indexer"
import {
  addSessionGrant,
  hasSessionGrant,
  resetSessionGrantCacheForTests
} from "@/background/lib/tool-session-grants"
import {
  recallTabNotes,
  rememberTabNote,
  resetTabNotesForTests
} from "@/background/lib/turn-tab-notes"
import {
  flushDiagnosticEvents,
  getDiagnosticEvents,
  recordDiagnosticEvent
} from "@/lib/diagnostics/diagnostic-recorder"
import { vectorDb } from "@/lib/embeddings/db"
import {
  activateMessageRevision,
  fenceMessageVectors,
  fenceSessionVectors
} from "@/lib/embeddings/message-revisions"
import { storeVector } from "@/lib/embeddings/storage"
import { queueMessageIndexJobs } from "@/lib/repositories/message-index-jobs"
import {
  createTemporaryChatId,
  createTurnId,
  TEMPORARY_ROW_ID_MIN
} from "@/lib/temporary-chat"
import { ToolRegistry } from "@/lib/tools/tool-registry"
import { chatWorkspaceKey } from "@/lib/workspaces/catalog"

vi.mock("@/lib/repositories/message-index-jobs", () => ({
  queueMessageIndexJobs: vi.fn(async () => undefined),
  listMessageIndexJobs: vi.fn(async () => []),
  listAgentResultMessageIds: vi.fn(async () => []),
  acknowledgeMessageIndexJob: vi.fn()
}))

/**
 * The stores beside the chat database that key data by chat, turn or message.
 * Each case runs the same write for a saved chat too, so it proves the write
 * would otherwise have happened.
 */
const chat = createTemporaryChatId()
const row = TEMPORARY_ROW_ID_MIN + 5
const session: Record<string, unknown> = {}
const inSession = () => JSON.stringify(session)

beforeEach(() => {
  for (const key of Object.keys(session)) delete session[key]
  Object.assign(chrome.storage, {
    session: {
      get: vi.fn(async (key: string) => ({ [key]: session[key] })),
      set: vi.fn(async (items: object) => void Object.assign(session, items)),
      remove: vi.fn(async (key: string) => void delete session[key])
    }
  })
  resetSessionGrantCacheForTests()
  resetTabNotesForTests()
})

describe("what a temporary chat adds outside the chat database", () => {
  it("leaves no vector, fence or revision in the search index", async () => {
    const vector = (sessionId: string, messageId: number) =>
      storeVector("words", [1, 0], {
        type: "chat",
        source: "chat",
        sessionId,
        messageId,
        timestamp: 1
      } as Parameters<typeof storeVector>[2])
    const rows = async () => [
      await vectorDb.vectors.count(),
      await vectorDb.messageState.count(),
      await vectorDb.deletedSessions.count()
    ]
    expect(await vector(chat, row)).toBe(0)
    await fenceMessageVectors([row])
    expect(await activateMessageRevision(row, "r")).toBe(false)
    await fenceSessionVectors(chat)
    expect(await rows()).toEqual([0, 0, 0])

    await activateMessageRevision(1, "r")
    await fenceSessionVectors("saved")
    expect(await rows()).toEqual([0, 1, 1])
  })

  it("queues no message for memory", async () => {
    await enqueueMessageIndexing([row])
    expect(queueMessageIndexJobs).not.toHaveBeenCalled()
    await enqueueMessageIndexing([row, 7])
    expect(queueMessageIndexJobs).toHaveBeenCalledWith([7], false)
  })

  it("still rebuilds memory, or goes on with it, when no message is named", async () => {
    await enqueueMessageIndexing([], { rebuild: true })
    expect(queueMessageIndexJobs).toHaveBeenLastCalledWith([], true)
    await enqueueMessageIndexing([])
    expect(queueMessageIndexJobs).toHaveBeenLastCalledWith([], false)
  })

  it("records no diagnostic event that names the chat or its turn", async () => {
    const event = {
      level: "error",
      code: "RPC_PROVIDER_FAILED",
      operation: "chat",
      surface: "background"
    } as const
    await recordDiagnosticEvent({ ...event, sessionId: chat })
    await recordDiagnosticEvent({ ...event, requestId: createTurnId(chat) })
    await flushDiagnosticEvents()
    expect(await getDiagnosticEvents()).toEqual([])
    await recordDiagnosticEvent({ ...event, sessionId: "saved" })
    expect(await getDiagnosticEvents()).toHaveLength(1)
  })

  it("keeps page notes and tool approvals in the worker only", async () => {
    const reader = { providerId: "ollama", model: "m" }
    await rememberTabNote({ ...reader, sessionId: chat }, 1, "private page")
    await rememberTabNote({ ...reader, sessionId: "saved" }, 1, "saved page")
    await addSessionGrant(chat, "current_tab")
    await addSessionGrant("saved", "current_tab")

    expect(inSession()).toContain("saved page")
    expect(inSession()).toContain("saved##")
    expect(inSession()).not.toContain("private page")
    expect(inSession()).not.toContain(chat)
    expect((await recallTabNotes({ ...reader, sessionId: chat }))(1)).toBe(
      "private page"
    )
    expect(await hasSessionGrant(chat, "current_tab")).toBe(true)
  })

  it("refuses the tools that store what the model wrote", async () => {
    const callTool = vi.fn(async () => ({ content: "stored" }))
    const registry = new ToolRegistry()
    registry.register({
      id: "internal",
      listTools: () =>
        ["save_artifact", "schedule_reminder", "current_tab"].map((name) => ({
          name,
          description: name,
          parameters: { type: "object" as const, properties: {} }
        })),
      callTool
    })
    await registry.listDefinitions()
    const call = (name: string, sessionId: string) =>
      registry.call(name, {}, { sessionId })
    expect(await call("save_artifact", chat)).toMatchObject({ isError: true })
    expect(await call("schedule_reminder", chat)).toMatchObject({
      isError: true
    })
    expect(callTool).not.toHaveBeenCalled()
    expect(await call("current_tab", chat)).toEqual({ content: "stored" })
    expect(await call("save_artifact", "saved")).toEqual({ content: "stored" })
  })

  it("carries its workspace in its id instead of the stored list", () => {
    const catalog = { active: "", items: [], membership: { saved: "work" } }
    expect(chatWorkspaceKey(catalog, createTemporaryChatId("work"))).toBe(
      "work"
    )
    expect(chatWorkspaceKey(catalog, chat)).toBe("")
    expect(chatWorkspaceKey(catalog, "saved")).toBe("work")
  })
})
