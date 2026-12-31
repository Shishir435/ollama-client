import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  type ChatStreamPort,
  ChatStreamSession,
  type ChatStreamSessionCallbacks
} from "@/application/turns/chat-stream-session"
import { MESSAGE_KEYS } from "@/lib/constants"
import { parseChatStreamClientEvent } from "@/protocol/streams/chat-stream"
import type { ChatMessage } from "@/types"

class FakePort implements ChatStreamPort {
  readonly posted: unknown[] = []
  readonly messageListeners = new Set<(message: unknown) => void>()
  readonly disconnectListeners = new Set<() => void>()
  disconnect = vi.fn()

  postMessage(message: never) {
    this.posted.push(message)
  }

  addMessageListener(listener: (message: unknown) => void) {
    this.messageListeners.add(listener)
  }

  removeMessageListener(listener: (message: unknown) => void) {
    this.messageListeners.delete(listener)
  }

  addDisconnectListener(listener: () => void) {
    this.disconnectListeners.add(listener)
  }

  removeDisconnectListener(listener: () => void) {
    this.disconnectListeners.delete(listener)
  }

  emit(message: unknown) {
    // Mirror the port dispatcher snapshot because listeners can detach during notification.
    for (const listener of Array.from(this.messageListeners)) listener(message)
  }

  drop() {
    // Mirror the port dispatcher snapshot because listeners can detach during notification.
    for (const listener of Array.from(this.disconnectListeners)) listener()
  }
}

const startOptions = {
  model: "llama3",
  messages: [{ role: "user" as const, content: "Hello" }]
}

describe("ChatStreamSession", () => {
  let ports: FakePort[]
  let callbacks: ChatStreamSessionCallbacks
  let rendered: ChatMessage[]

  beforeEach(() => {
    ports = []
    locked = new Set()
    rendered = []
    callbacks = {
      onAssistant: (assistant) => {
        rendered.push(assistant)
      },
      onStartRejected: vi.fn(),
      onTerminal: vi.fn()
    }
  })

  /** One chat lock shared by every session, as the browser shares it. */
  let locked: Set<string>
  const lockChat = async (sessionId: string) => {
    if (locked.has(sessionId)) return null
    locked.add(sessionId)
    return () => {
      locked.delete(sessionId)
    }
  }

  const createSession = () =>
    new ChatStreamSession(
      {
        connectPort: () => {
          const port = new FakePort()
          ports.push(port)
          return port
        },
        schedule: (callback) => callback(),
        createRequestId: () => "request-1",
        lockChat
      },
      callbacks
    )

  it("preserves the source policy through the legacy stream envelope", () => {
    const session = createSession()
    const retrievalPolicy = {
      memoryEnabled: false,
      ragEnabled: true,
      groundedOnlyMode: false,
      fileIds: ["attached-file"]
    }
    session.start({ ...startOptions, retrievalPolicy })
    expect(parseChatStreamClientEvent(ports[0].posted[0])).toMatchObject({
      success: true,
      data: { payload: { retrievalPolicy } }
    })
  })

  it("enforces single-flight before and after a port is opened", () => {
    const session = createSession()
    const claim = session.claimStream()

    expect(claim).not.toBeNull()
    expect(session.claimStream()).toBeNull()
    expect(session.start(startOptions, claim ?? undefined)).toBe(true)
    expect(session.start({ ...startOptions, model: "other" })).toBe(false)
    expect(ports).toHaveLength(1)
    expect(callbacks.onStartRejected).toHaveBeenCalledWith("request-1")
  })

  describe("claiming a chat across surfaces", () => {
    const claimed = async (session: ChatStreamSession, chat = "a") => {
      const claim = session.claimStream()
      if (!claim) throw new Error("no claim")
      return { claim, held: await session.lockChat(claim, chat) }
    }

    it("holds the chat until the answer ends", async () => {
      const [panel, tab] = [createSession(), createSession()]
      const { claim, held } = await claimed(panel)
      expect(held).toBe(true)
      panel.start(startOptions, claim)

      const refused = await claimed(tab)
      expect(refused.held).toBe(false)
      tab.releaseStreamClaim(refused.claim)
      expect(locked).toEqual(new Set(["a"]))

      panel.stop()
      expect((await claimed(tab)).held).toBe(true)
    })

    it("lets go when the turn is given up before it starts", async () => {
      const session = createSession()
      const { claim } = await claimed(session)
      session.releaseStreamClaim(claim)
      expect(locked.size).toBe(0)

      const next = await claimed(session)
      session.releaseStreamClaim(claim)
      expect(next.held).toBe(true)
      expect(locked.size).toBe(1)
    })

    it("keeps no lock for a claim released while it waited", async () => {
      const session = createSession()
      const claim = session.claimStream()
      if (!claim) throw new Error("no claim")
      const waiting = session.lockChat(claim, "a")
      session.releaseStreamClaim(claim)
      expect(await waiting).toBe(false)
      expect(locked.size).toBe(0)
    })

    it("swaps the chat when the turn moves to another one", async () => {
      const session = createSession()
      const { claim } = await claimed(session)
      await session.lockChat(claim, "b")
      expect(locked).toEqual(new Set(["b"]))
    })
  })

  describe("following a turn another surface started", () => {
    const generatedMessage: ChatMessage = {
      id: 8,
      role: "assistant",
      content: "",
      done: false
    }
    const follow = (session: ChatStreamSession) =>
      session.follow("turn-1", { ...startOptions, generatedMessage })
    const snapshot = {
      version: 1,
      type: "stream_snapshot",
      requestId: "turn-1",
      seq: 4,
      sequenceReset: false,
      status: "generating",
      assistant: { role: "assistant", content: "So far", done: false }
    }

    it("asks for all of it and then shows the live stream", () => {
      callbacks.onActivityChange = vi.fn()
      const session = createSession()

      expect(follow(session)).toBe(true)
      expect(ports[0].posted).toEqual([
        expect.objectContaining({
          type: MESSAGE_KEYS.PROVIDER.RECONNECT_STREAM,
          payload: { requestId: "turn-1", afterSeq: -1 }
        })
      ])
      expect(callbacks.onActivityChange).toHaveBeenLastCalledWith({
        loading: true,
        streaming: false
      })

      ports[0].emit(snapshot)
      expect(rendered.at(-1)).toMatchObject({ content: "So far" })
      expect(callbacks.onActivityChange).toHaveBeenLastCalledWith({
        loading: true,
        streaming: true
      })
    })

    it("refuses a second answer, and any follow while one runs", () => {
      const session = createSession()
      follow(session)
      expect(session.start(startOptions)).toBe(false)
      expect(follow(session)).toBe(false)
      expect(ports).toHaveLength(1)
    })

    it("reattaches after a lost port", () => {
      const session = createSession()
      follow(session)
      ports[0].drop()
      expect(ports[1].posted).toEqual([
        expect.objectContaining({
          type: MESSAGE_KEYS.PROVIDER.RECONNECT_STREAM
        })
      ])
    })

    it("lets go without stopping the turn, and never lets go of its own", () => {
      const session = createSession()
      follow(session)
      session.unfollow()
      expect(ports[0].posted).toHaveLength(1)
      expect(ports[0].disconnect).toHaveBeenCalled()

      expect(session.start(startOptions)).toBe(true)
      session.unfollow()
      expect(session.start(startOptions)).toBe(false)
    })
  })

  it("shows the steps before the model is asked, and none after it answers", () => {
    const session = createSession()
    session.start(startOptions)
    const progress = (label: string) => ({
      version: 1,
      type: "context_progress",
      requestId: "request-1",
      events: [
        {
          id: "file-indexing",
          kind: "searching_files",
          label,
          status: "running",
          startedAt: 1
        }
      ]
    })
    ports[0].emit(progress("Indexing file"))
    expect(rendered.at(-1)?.metrics?.activityEvents).toMatchObject([
      { label: "Indexing file", status: "running" }
    ])
    ports[0].emit({ seq: 0, delta: "Hello" })
    ports[0].emit(progress("Too late"))
    expect(rendered.at(-1)?.content).toBe("Hello")
    expect(JSON.stringify(rendered.at(-1))).not.toContain("Too late")
  })

  it("parses and reduces stream events without React", () => {
    const session = createSession()
    expect(session.start(startOptions)).toBe(true)

    ports[0].emit({ seq: 0, delta: "Hello" })
    ports[0].emit({ seq: 1, delta: " world", done: true })

    expect(rendered.at(-1)).toMatchObject({ content: "Hello" })
    expect(callbacks.onTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        message: expect.objectContaining({
          content: "Hello world",
          done: true
        })
      }),
      startOptions
    )
    expect(ports[0].disconnect).toHaveBeenCalledOnce()
  })

  it("reconnects a durable stream and ignores the replaced port", () => {
    const session = createSession()
    const durableTurn = {
      submission: {
        id: "turn-1",
        sessionId: "session-1",
        mode: "new" as const,
        model: "llama3",
        request: {
          version: 1 as const,
          context: {
            rawInput: "Hello",
            messages: [],
            hasTabContext: false,
            contextText: "",
            tabDocuments: [],
            memoryEnabled: false,
            maxTabContextChars: 1000,
            maxRagContextChars: 1000,
            groundedOnlyMode: false,
            selectedModel: "llama3",
            selectedModelRef: null
          },
          userMessage: { role: "user" as const, content: "Hello" }
        },
        createdAt: 1
      },
      userMessageId: 1,
      assistantMessageId: 2
    }
    session.start({ ...startOptions, durableTurn })
    const firstPort = ports[0]
    const queuedFirstPortListener = [...firstPort.messageListeners][0]
    firstPort.emit({ seq: 3, delta: "partial" })
    firstPort.drop()

    expect(ports).toHaveLength(2)
    expect(ports[1].posted.at(-1)).toEqual({
      version: 1,
      type: MESSAGE_KEYS.PROVIDER.RECONNECT_STREAM,
      payload: { requestId: "turn-1", afterSeq: 3 }
    })
    expect(firstPort.messageListeners.size).toBe(0)

    // A browser event can already be queued when the disconnect callback
    // detaches its listener. Source-port identity, not listener removal alone,
    // keeps that old event out of the reconnected stream.
    queuedFirstPortListener({ seq: 4, delta: " stale" })
    ports[1].emit({ seq: 4, delta: " resumed", done: true })
    expect(callbacks.onTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ content: "partial resumed" })
      }),
      expect.anything()
    )
  })

  it("cancels while a reconnect is scheduled without reopening a port", () => {
    const scheduled: Array<() => void> = []
    const stopDurableTurn = vi.fn()
    const session = new ChatStreamSession(
      {
        connectPort: () => {
          const port = new FakePort()
          ports.push(port)
          return port
        },
        schedule: (callback, delayMs) =>
          delayMs === 250 ? scheduled.push(callback) : callback(),
        createRequestId: () => "request-1",
        stopDurableTurn
      },
      callbacks
    )
    const durableTurn = {
      submission: {
        id: "turn-cancel-reconnect",
        sessionId: "session-1",
        mode: "new" as const,
        model: "llama3",
        request: {
          version: 1 as const,
          context: {
            rawInput: "Hello",
            messages: [],
            hasTabContext: false,
            contextText: "",
            tabDocuments: [],
            memoryEnabled: false,
            maxTabContextChars: 1000,
            maxRagContextChars: 1000,
            groundedOnlyMode: false,
            selectedModel: "llama3",
            selectedModelRef: null
          },
          userMessage: { role: "user" as const, content: "Hello" }
        },
        createdAt: 1
      },
      userMessageId: 1,
      assistantMessageId: 2
    }

    session.start({ ...startOptions, durableTurn })
    ports[0].emit({ delta: "partial" })
    ports[0].drop()
    expect(scheduled).toHaveLength(1)

    expect(session.stop()).toBe(true)
    scheduled[0]()

    expect(stopDurableTurn).toHaveBeenCalledExactlyOnceWith(
      "turn-cancel-reconnect"
    )
    expect(ports).toHaveLength(1)
    expect(rendered.at(-1)).toMatchObject({
      content: "partial",
      done: true
    })
    expect(rendered.at(-1)?.metrics?.interrupted).toBeUndefined()
  })

  describe("drawing streamed text", () => {
    const timers: Array<() => void> = []
    const start = () => {
      timers.length = 0
      const session = new ChatStreamSession(
        {
          connectPort: () => {
            const port = new FakePort()
            ports.push(port)
            return port
          },
          schedule: (callback) => timers.push(callback),
          createRequestId: () => "request-1"
        },
        callbacks
      )
      session.start(startOptions)
      rendered.length = 0
      return session
    }
    const contents = () => rendered.map((message) => message.content)

    it("draws the first token at once and groups the ones behind it", () => {
      start()
      for (const delta of ["a", "b", "c"]) ports[0].emit({ delta })
      expect(contents()).toEqual(["a"])
      timers.shift()?.()
      expect(contents()).toEqual(["a", "abc"])
      timers.shift()?.()
      expect(timers).toHaveLength(0)
      ports[0].emit({ delta: "d" })
      expect(contents()).toEqual(["a", "abc", "abcd"])
    })

    it("never draws a waiting partial over the finished answer", () => {
      start()
      for (const delta of ["a", "b"]) ports[0].emit({ delta })
      ports[0].emit({ delta: "c", done: true })
      expect(callbacks.onTerminal).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ content: "abc" })
        }),
        startOptions
      )
      timers.shift()?.()
      expect(contents()).toEqual(["a"])
    })

    it("draws waiting text when the user stops", () => {
      const session = start()
      for (const delta of ["a", "b"]) ports[0].emit({ delta })
      session.stop()
      timers.shift()?.()
      expect(rendered).toHaveLength(2)
      expect(rendered.at(-1)).toMatchObject({ content: "ab", done: true })
    })
  })

  describe("a worker that went silent", () => {
    const durableTurn = {
      submission: {
        id: "turn-silent",
        sessionId: "session-1",
        mode: "new" as const,
        model: "llama3",
        request: {
          version: 1 as const,
          context: {
            rawInput: "Hello",
            messages: [],
            hasTabContext: false,
            contextText: "",
            tabDocuments: [],
            memoryEnabled: false,
            maxTabContextChars: 1000,
            maxRagContextChars: 1000,
            groundedOnlyMode: false,
            selectedModel: "llama3",
            selectedModelRef: null
          },
          userMessage: { role: "user" as const, content: "Hello" }
        },
        createdAt: 1
      },
      userMessageId: 1,
      assistantMessageId: 2
    }
    let check: (() => void) | undefined
    const start = (durable = true) => {
      const session = new ChatStreamSession(
        {
          connectPort: () => {
            const port = new FakePort()
            ports.push(port)
            return port
          },
          schedule: (callback) => callback(),
          watch: (callback) => {
            check = callback
            return () => {
              check = undefined
            }
          },
          createRequestId: () => "request-1"
        },
        callbacks
      )
      session.start(durable ? { ...startOptions, durableTurn } : startOptions)
      return session
    }
    const wait = (checks: number) => {
      for (let count = 0; count < checks; count += 1) check?.()
    }
    beforeEach(() => {
      check = undefined
    })

    it("is asked again over a new port, though the old one never closed", () => {
      start()
      ports[0].emit({ delta: "partial" })
      wait(3)
      expect(ports).toHaveLength(2)
      expect(ports[0].disconnect).toHaveBeenCalled()
      expect(ports[1].posted[0]).toMatchObject({
        type: MESSAGE_KEYS.PROVIDER.RECONNECT_STREAM
      })
      ports[1].emit({
        version: 1,
        type: "stream_snapshot",
        requestId: "turn-silent",
        seq: -1,
        sequenceReset: true,
        status: "completed",
        assistant: { role: "assistant", content: "whole answer", done: true }
      })
      expect(rendered.at(-1)).toMatchObject({ content: "whole answer" })
      expect(check).toBeUndefined()
    })

    it("is left alone while it says it is alive", () => {
      start()
      for (let round = 0; round < 5; round += 1) {
        wait(2)
        ports[0].emit({ version: 1, type: "stream_alive" })
      }
      expect(ports).toHaveLength(1)
    })

    it("ends the answer as interrupted when nobody ever replies", () => {
      start()
      ports[0].emit({ delta: "partial" })
      wait(30)
      expect(ports).toHaveLength(4)
      expect(rendered.at(-1)).toMatchObject({
        content: "partial",
        done: true,
        metrics: { interrupted: true }
      })
      expect(check).toBeUndefined()
    })

    it("closes an answer whose turn failed without a last word", () => {
      start()
      ports[0].emit({ delta: "partial" })
      ports[0].emit({
        version: 1,
        type: "stream_snapshot",
        requestId: "turn-silent",
        seq: -1,
        sequenceReset: true,
        status: "failed"
      })
      expect(rendered.at(-1)).toMatchObject({ done: true })
      expect(check).toBeUndefined()
    })

    it("watches only turns that can be picked up again", () => {
      start(false)
      expect(check).toBeUndefined()
    })
  })

  it("admits a replacement only after the previous stream settles", () => {
    const session = createSession()
    expect(session.start(startOptions)).toBe(true)
    const firstPort = ports[0]
    const queuedFirstPortListener = [...firstPort.messageListeners][0]

    firstPort.emit({ delta: "first", done: true })
    expect(session.start({ ...startOptions, model: "replacement" })).toBe(true)
    expect(ports).toHaveLength(2)

    queuedFirstPortListener({ delta: " stale", done: true })
    ports[1].emit({ delta: "second", done: true })

    expect(callbacks.onTerminal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ content: "second" })
      }),
      expect.objectContaining({ model: "replacement" })
    )
  })

  it("cancels with the active request id and cleanly finalizes the partial", () => {
    const session = createSession()
    session.start(startOptions)
    ports[0].emit({ delta: "partial" })

    expect(session.stop()).toBe(true)
    expect(ports[0].posted.at(-1)).toEqual({
      version: 1,
      type: MESSAGE_KEYS.PROVIDER.STOP_GENERATION,
      payload: { requestId: "request-1" }
    })
    expect(rendered.at(-1)).toMatchObject({
      content: "partial",
      done: true
    })
    expect(rendered.at(-1)?.metrics?.interrupted).toBeUndefined()
  })
})
