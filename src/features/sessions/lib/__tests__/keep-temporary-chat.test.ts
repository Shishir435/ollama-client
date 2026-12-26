import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import type { ContextReceipt } from "@ollama-client/contracts/turns"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import {
  chatSessionStore,
  useChatSessionStore
} from "@/features/sessions/stores/chat-session-store"
import { useLeaveQuestion } from "@/features/sessions/stores/temporary-chat"
import {
  type ChatDbEngine,
  createChatDbEngine
} from "@/lib/persistence/chat-db-engine"
import * as repo from "@/lib/repositories/chat-history"
import { createTurnRun, updateTurnRun } from "@/lib/repositories/turn-runs"
import {
  createTurnId,
  isTemporaryChatId,
  isTemporaryRowId,
  savedChatId
} from "@/lib/temporary-chat"
import { requestSessionDelete } from "@/protocol/session-client"
import { keepTemporaryChat } from "../keep-temporary-chat"

/**
 * The real store, repositories and database engine. Only the panel's port to
 * the owner is stood in for: releasing it ends the chat at once, as the owner
 * does after its grace period.
 */
const lease = vi.hoisted(() => ({
  end: (_chatId: string) => undefined as unknown
}))
vi.mock("@/lib/persistence/temporary-chat-lease", () => ({
  leaseTemporaryChat: async (chatId: string) => () => lease.end(chatId)
}))
vi.mock("@/protocol/session-client", () => ({
  requestSessionDelete: vi.fn(async () => undefined)
}))

const TIMEOUT = 25_000
const MARKER = "marker-kept-19c4"
let wasm: ArrayBuffer
let engine: ChatDbEngine
const store = () => chatSessionStore.getState()
const say = (sessionId: string, role: "user" | "assistant", content: string) =>
  store().addMessage(sessionId, { role, content, done: true })

/** What a backup or a copy of the profile would hold. */
const onDisk = async (text: string): Promise<boolean> => {
  await engine.submit({ op: "flush" })
  const bytes = (await engine.submit({ op: "exportDb" })) as ArrayBuffer
  return Buffer.from(new Uint8Array(bytes)).includes(text)
}

beforeAll(() => {
  const file = readFileSync(
    createRequire(import.meta.url).resolve(
      "@sqlite.org/sqlite-wasm/sqlite3.wasm"
    )
  )
  wasm = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)
})

beforeEach(async () => {
  engine = createChatDbEngine({ wasmBinary: Promise.resolve(wasm) })
  await engine.submit({ op: "setBackend", backend: "legacy" })
  globalThis.__persistenceHostCall = (request) => engine.submit(request)
  lease.end = (chatId) => engine.submit({ op: "endTemporaryChat", chatId })
  chatInputStore.setState({ input: "", draftSessionId: null })
  loadStreamStore.setState({ isLoading: false, isStreaming: false })
  chatSessionStore.setState({
    sessions: [],
    currentSessionId: null,
    hasSession: false,
    hydrated: true
  })
}, TIMEOUT)

afterEach(async () => {
  await engine.submit({ op: "reset", preserveSettings: false })
  globalThis.__persistenceHostCall = undefined
}, TIMEOUT)

it(
  "keeps a chat as an ordinary one: order, branches, receipts and draft",
  async () => {
    await store().createSession()
    const temporary = await store().createTemporarySession()
    expect(isTemporaryChatId(temporary)).toBe(true)
    const question = await say(temporary, "user", `question ${MARKER}`)
    const first = await say(temporary, "assistant", "first answer")
    const edited = Number(
      await store().forkMessage(temporary, question, "edited question")
    )
    const second = await say(temporary, "assistant", "second answer")
    const followUp = await say(temporary, "user", "follow-up")
    expect(
      [question, first, edited, second, followUp].every(isTemporaryRowId)
    ).toBe(true)
    const turnId = createTurnId(temporary)
    await createTurnRun({
      id: turnId,
      sessionId: temporary,
      mode: "new",
      model: "m",
      request: { version: 1 } as TurnSubmission["request"],
      createdAt: 1
    })
    await updateTurnRun(turnId, {
      status: "building_context",
      userMessageId: edited,
      assistantMessageId: second,
      contextReceipt: {
        turnId,
        sessionId: temporary,
        note: MARKER
      } as unknown as ContextReceipt
    })
    expect(await updateTurnRun(turnId, { status: "completed" })).toBe(true)
    expect(await onDisk(MARKER)).toBe(false)
    chatInputStore.getState().setInput("half-written")

    const { id } = await keepTemporaryChat(temporary)

    expect(isTemporaryChatId(id)).toBe(false)
    /** Page marks are made with this id, so a kept chat still knows its pages. */
    expect(id).toBe(savedChatId(temporary))
    expect(store().currentSessionId).toBe(id)
    expect(useLeaveQuestion.getState().answer).toBeUndefined()
    expect(chatInputStore.getState().input).toBe("half-written")
    await vi.waitFor(() =>
      expect(
        useChatSessionStore
          .getState()
          .sessions.find((session) => session.id === id)
          ?.messages?.map((message) => message.content)
      ).toEqual(["edited question", "second answer", "follow-up"])
    )
    const saved = await repo.getMessagesBySessionOrderedByTimestamp(id)
    saved.sort((a, b) => Number(a.id) - Number(b.id))
    expect(saved.map((message) => message.content)).toEqual([
      `question ${MARKER}`,
      "first answer",
      "edited question",
      "second answer",
      "follow-up"
    ])
    expect(saved.some((message) => isTemporaryRowId(message.id))).toBe(false)
    expect(saved[1].parentId).toBe(saved[0].id)
    expect(saved[2].parentId).toBe(saved[0].parentId)
    expect(saved[3].parentId).toBe(saved[2].id)
    expect(saved[4].parentId).toBe(saved[3].id)
    expect(await onDisk(MARKER)).toBe(true)
    expect(await onDisk(temporary)).toBe(false)
    expect(await onDisk("temporary-turn:")).toBe(false)
    expect(store().sessions.some((s) => s.id === temporary)).toBe(false)
    expect(await repo.getSession(temporary)).toBeUndefined()

    const receipts = (await engine.submit({
      op: "query",
      sql: "SELECT id, userMessageId, assistantMessageId, contextReceipt FROM turn_runs"
    })) as Array<Record<string, unknown>>
    expect(receipts).toEqual([
      {
        id: turnId.replace("temporary-turn:", ""),
        userMessageId: saved[2].id,
        assistantMessageId: saved[3].id,
        contextReceipt: JSON.stringify({
          turnId: turnId.replace("temporary-turn:", ""),
          sessionId: id,
          note: MARKER
        })
      }
    ])

    /** It goes on as any saved chat does. */
    const next = await say(id, "assistant", "after keeping")
    expect(isTemporaryRowId(next)).toBe(false)
  },
  TIMEOUT
)

it(
  "leaves the temporary chat open when saving fails",
  async () => {
    const temporary = await store().createTemporarySession()
    await say(temporary, "user", MARKER)
    const save = vi
      .spyOn(repo, "bulkPutSessions")
      .mockRejectedValueOnce(new Error("disk full"))
    await expect(keepTemporaryChat(temporary)).rejects.toThrow("disk full")
    save.mockRestore()
    expect(store().currentSessionId).toBe(temporary)
    expect(await repo.getMessagesBySession(temporary)).toHaveLength(1)
    expect(await onDisk(MARKER)).toBe(false)
  },
  TIMEOUT
)

it(
  "saves the chat but leaves the user where they went meanwhile",
  async () => {
    const other = await store().createSession()
    const temporary = await store().createTemporarySession()
    await say(temporary, "user", MARKER)
    chatInputStore.getState().setInput("draft of the temporary chat")
    const write = repo.bulkPutSessions
    const save = vi
      .spyOn(repo, "bulkPutSessions")
      .mockImplementationOnce(async (sessions) => {
        const leave = store().setCurrentSessionId(other)
        useLeaveQuestion.getState().answer?.(true)
        await leave
        chatInputStore.getState().setInput("draft of the other chat")
        return write(sessions)
      })

    const { id } = await keepTemporaryChat(temporary)

    save.mockRestore()
    expect(store().currentSessionId).toBe(other)
    expect(chatInputStore.getState().input).toBe("draft of the other chat")
    expect(store().sessions.map((session) => session.id)).toContain(id)
    expect(await repo.getMessagesBySession(id)).toHaveLength(1)
  },
  TIMEOUT
)

it(
  "asks before a switch that would lose messages, and forgets them on yes",
  async () => {
    const saved = await store().createSession()
    const temporary = await store().createTemporarySession()
    await say(temporary, "user", MARKER)

    const stay = store().setCurrentSessionId(saved)
    useLeaveQuestion.getState().answer?.(false)
    await stay
    expect(store().currentSessionId).toBe(temporary)

    const newChat = store().createSession()
    useLeaveQuestion.getState().answer?.(false)
    expect(await newChat).toBe(temporary)

    const leave = store().setCurrentSessionId(saved)
    useLeaveQuestion.getState().answer?.(true)
    await leave
    expect(store().currentSessionId).toBe(saved)
    expect(store().sessions.map((session) => session.id)).toEqual([saved])
    expect(await repo.getMessagesBySession(temporary)).toEqual([])
    expect(await onDisk(MARKER)).toBe(false)
  },
  TIMEOUT
)

it(
  "leaves an empty temporary chat without asking",
  async () => {
    const saved = await store().createSession()
    await store().createTemporarySession()
    await store().setCurrentSessionId(saved)
    expect(useLeaveQuestion.getState().answer).toBeUndefined()
    expect(store().currentSessionId).toBe(saved)
  },
  TIMEOUT
)

it(
  "keeps an open temporary chat through a refresh, and clears it without a stored delete",
  async () => {
    const saved = await store().createSession()
    const temporary = await store().createTemporarySession()
    await say(temporary, "user", MARKER)
    await store().refreshSessions()
    expect(store().currentSessionId).toBe(temporary)

    await store().deleteSession(temporary)
    expect(requestSessionDelete).not.toHaveBeenCalled()
    expect(store().currentSessionId).toBe(saved)
    expect(await repo.getMessagesBySession(temporary)).toEqual([])
  },
  TIMEOUT
)
