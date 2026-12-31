import { beforeEach, describe, expect, it, vi } from "vitest"
import { MESSAGE_KEYS } from "@/lib/constants"
import { createTemporaryChatId, createTurnId } from "@/lib/temporary-chat"

const connectListeners = new Set<(port: unknown) => void>()

vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: {
      id: "extension-id",
      getURL: () => "chrome-extension://extension-id/",
      onConnect: {
        addListener: (listener: (port: unknown) => void) => {
          connectListeners.add(listener)
        }
      }
    }
  }
}))

const turns = vi.hoisted(() => ({
  requestDurableTurnStop: vi.fn(async () => undefined),
  handleStartTurn: vi.fn(async () => undefined),
  abortAndClearController: vi.fn(),
  forgetTabNotes: vi.fn(async () => undefined),
  forgetSentContext: vi.fn(async () => undefined),
  clearSessionGrants: vi.fn(async () => undefined),
  allowSleep: vi.fn(),
  keepWorkerAwake: vi.fn()
}))
vi.mock("@/lib/worker-heartbeat", () => ({
  keepWorkerAwake: turns.keepWorkerAwake
}))
vi.mock("@/background/lib/turn-tab-notes", () => ({
  forgetTabNotes: turns.forgetTabNotes
}))
vi.mock("@/background/lib/tool-session-grants", () => ({
  clearSessionGrants: turns.clearSessionGrants
}))

vi.mock("@/background/durable-turn-runtime", () => ({
  requestDurableTurnStop: turns.requestDurableTurnStop,
  reconnectDurableTurn: vi.fn()
}))
vi.mock("@/background/handlers/handle-start-turn", () => ({
  handleStartTurn: turns.handleStartTurn
}))
vi.mock("@/background/lib/abort-controller-registry", () => ({
  abortAndClearController: turns.abortAndClearController
}))
vi.mock("@/background/lib/sent-context", () => ({
  forgetSentContext: turns.forgetSentContext
}))
vi.mock("@/protocol/streams", () => ({
  ChatStreamServerEventSchema: {
    safeParse: (data: unknown) => ({ success: true, data })
  },
  CHAT_STREAM_EVENT_TYPES: { ALIVE: "stream_alive" },
  STREAM_ALIVE_INTERVAL_MS: 10_000,
  STREAM_PROTOCOL_VERSION: 1,
  parseChatStreamClientEvent: (message: unknown) => ({
    success: true,
    data: message
  })
}))

const { registerPortRouter } = await import("@/background/port-router")

const createPort = (name: string) => ({
  name,
  sender: {
    id: "extension-id",
    url: "chrome-extension://extension-id/sidepanel.html"
  },
  postMessage: vi.fn(),
  disconnect: vi.fn(),
  onMessage: { addListener: vi.fn() },
  onDisconnect: { addListener: vi.fn() }
})

const connect = (port: unknown) => {
  for (const listener of connectListeners) listener(port)
}

describe("registerPortRouter", () => {
  beforeEach(() => {
    connectListeners.clear()
    turns.keepWorkerAwake.mockReturnValue(turns.allowSleep)
    registerPortRouter()
  })

  it("takes the chat and selection ports it owns", () => {
    for (const name of [
      MESSAGE_KEYS.PROVIDER.STREAM_RESPONSE,
      MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION,
      MESSAGE_KEYS.BROWSER.SELECTION_BRIDGE_PORT
    ]) {
      const port = createPort(name)
      connect(port)
      expect(port.onMessage.addListener).toHaveBeenCalled()
      expect(port.disconnect).not.toHaveBeenCalled()
    }
  })

  it("leaves another feature's port entirely alone", () => {
    const port = createPort("unrelated-port")

    connect(port)

    expect(port.onMessage.addListener).not.toHaveBeenCalled()
    expect(port.onDisconnect.addListener).not.toHaveBeenCalled()
    expect(port.disconnect).not.toHaveBeenCalled()
  })

  const startThenDisconnect = async (turnId: string) => {
    vi.clearAllMocks()
    const port = createPort(MESSAGE_KEYS.PROVIDER.STREAM_RESPONSE)
    connect(port)
    await port.onMessage.addListener.mock.calls[0][0]({
      type: MESSAGE_KEYS.PROVIDER.START_TURN,
      payload: { start: { submission: { id: turnId } } }
    })
    expect(turns.handleStartTurn).toHaveBeenCalledOnce()
    for (const [listener] of port.onDisconnect.addListener.mock.calls)
      listener()
  }

  it("stops a temporary chat's answer when its panel goes away", async () => {
    const turnId = createTurnId(createTemporaryChatId())
    await startThenDisconnect(turnId)
    expect(turns.requestDurableTurnStop).toHaveBeenCalledWith(turnId)
    expect(turns.abortAndClearController).toHaveBeenCalledWith(turnId)
  })

  it("lets a saved chat's answer finish without its panel", async () => {
    const turnId = createTurnId("saved")
    await startThenDisconnect(turnId)
    expect(turns.requestDurableTurnStop).not.toHaveBeenCalled()
    expect(turns.abortAndClearController).not.toHaveBeenCalledWith(turnId)
  })

  it("drops a temporary chat's page notes and tool approvals when it ends", () => {
    const chatId = createTemporaryChatId()
    const port = createPort(`temporary-chat-lease/${chatId}`)
    connect(port)
    expect(turns.forgetTabNotes).not.toHaveBeenCalled()
    port.onDisconnect.addListener.mock.calls[0][0]()
    expect(turns.forgetTabNotes).toHaveBeenCalledWith(chatId)
    expect(turns.forgetSentContext).toHaveBeenCalledWith(chatId)
    expect(turns.clearSessionGrants).toHaveBeenCalledWith(chatId)
  })

  /** The panel cannot see a worker die, so a living one has to keep speaking. */
  it("says it is alive until the panel goes away", async () => {
    vi.useFakeTimers()
    try {
      const port = createPort(MESSAGE_KEYS.PROVIDER.STREAM_RESPONSE)
      connect(port)
      await port.onMessage.addListener.mock.calls[0][0]({
        type: MESSAGE_KEYS.PROVIDER.START_TURN,
        payload: { start: { submission: { id: createTurnId("saved") } } }
      })
      vi.advanceTimersByTime(20_000)
      expect(port.postMessage.mock.calls).toEqual([
        [{ version: 1, type: "stream_alive" }],
        [{ version: 1, type: "stream_alive" }]
      ])
      for (const [listener] of port.onDisconnect.addListener.mock.calls)
        listener()
      vi.advanceTimersByTime(20_000)
      expect(port.postMessage).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(["resolves", "rejects"])(
    "keeps the worker awake until a request %s",
    async (outcome) => {
      vi.clearAllMocks()
      let settle!: () => void
      turns.handleStartTurn.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === "resolves"
                ? resolve(undefined)
                : reject(new Error("failed"))
          })
      )
      const port = createPort(MESSAGE_KEYS.PROVIDER.STREAM_RESPONSE)
      connect(port)
      const handled = port.onMessage.addListener.mock.calls[0]
        [0]({
          type: MESSAGE_KEYS.PROVIDER.START_TURN,
          payload: { start: { submission: { id: createTurnId("saved") } } }
        })
        .catch(() => undefined)

      expect(turns.keepWorkerAwake).toHaveBeenCalledOnce()
      expect(turns.allowSleep).not.toHaveBeenCalled()
      settle()
      await handled
      expect(turns.allowSleep).toHaveBeenCalledOnce()
    }
  )
})
