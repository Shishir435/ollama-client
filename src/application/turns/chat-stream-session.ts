import type { RetrievalPolicy } from "@ollama-client/contracts/context"
import {
  makeStreamReducerState,
  reduceStreamEvent,
  type StreamReducerState,
  type StreamReduction,
  type StreamTerminal
} from "@ollama-client/runtime-core/chat-stream-reducer"
import type { DurableTurnStart } from "@/application/turns/turn-contract"
import { MESSAGE_KEYS } from "@/lib/constants"
import {
  CHAT_STREAM_EVENT_TYPES,
  type ChatStreamClientEvent,
  type ChatStreamServerEvent,
  parseChatStreamServerEvent,
  STREAM_ALIVE_INTERVAL_MS,
  STREAM_PROTOCOL_VERSION
} from "@/protocol/streams"
import type { ChatMessage } from "@/types"

export type ChatStreamClaim = symbol

export interface ChatStreamStartOptions {
  model: string
  providerId?: string
  messages: ChatMessage[]
  sessionId?: string
  generatedMessage?: ChatMessage
  /** See {@link import("@/types/messaging").ChatWithModelMessage}. */
  clientContextPrepared?: boolean
  retrievalPolicy?: RetrievalPolicy
  durableTurn?: DurableTurnStart & { assistantMessageId: number }
}

export interface ChatStreamPort {
  postMessage(message: ChatStreamClientEvent): void
  disconnect(): void
  addMessageListener(listener: (message: unknown) => void): void
  removeMessageListener(listener: (message: unknown) => void): void
  addDisconnectListener(listener: () => void): void
  removeDisconnectListener(listener: () => void): void
}

export interface ChatStreamSessionCallbacks {
  onAssistant?: (
    assistant: ChatMessage,
    options: ChatStreamStartOptions
  ) => void | Promise<void>
  onActivityChange?: (activity: {
    loading: boolean
    streaming: boolean
  }) => void
  onToken?: (token: string) => void
  onTerminal?: (
    terminal: StreamTerminal<ChatMessage>,
    options: ChatStreamStartOptions
  ) => void
  onWarning?: (
    warning: Extract<
      ChatStreamServerEvent,
      { type: typeof CHAT_STREAM_EVENT_TYPES.CONTEXT_WARNING }
    >["payload"]
  ) => void
  onInvalidEvent?: (issueCount: number) => void
  onStartRejected?: (requestId: string | null) => void
  onStopWithoutActiveStream?: () => void
  onStopError?: (error: unknown) => void
  onDisconnectError?: (message: string) => void
}

export interface ChatStreamSessionDependencies {
  connectPort: () => ChatStreamPort
  schedule: (callback: () => void, delayMs: number) => unknown
  /** Run a check at an interval until the returned function is called. */
  watch?: (check: () => void, everyMs: number) => () => void
  createRequestId: () => string
  /** Take a chat for this surface alone; `null` when another one is answering in it. */
  lockChat?: (sessionId: string) => Promise<(() => void) | null>
  getLastDisconnectError?: () => string | undefined
  /** Reaches the background even when the worker behind the port has died. */
  stopDurableTurn?: (turnId: string) => void
}

interface ActiveStream {
  requestId: string
  options: ChatStreamStartOptions
  requestMessage: ChatStreamClientEvent
  /** The background owns the turn, so a lost port is reattached, not restarted. */
  durable: boolean
  /** Another surface started this turn; this one only shows it. */
  followed: boolean
  /** Lets the other surfaces answer in this chat again. */
  unlockChat?: () => void
  port: ChatStreamPort
  state: StreamReducerState<ChatMessage>
  settled: boolean
  resumeAttempts: number
  /** The worker said something since the last silence check. */
  heard: boolean
  silentChecks: number
  silentReconnects: number
  stopWatching?: () => void
  /** A draw happened within the last interval, so the next one waits for it. */
  renderCooling: boolean
  /** Text arrived that has not been drawn yet. */
  renderDue: boolean
  messageListener?: (message: unknown) => void
  disconnectListener?: () => void
}

/**
 * A local model can send hundreds of tokens a second, and each one redraws the
 * whole panel. Text that arrives inside this window is drawn together.
 */
const RENDER_INTERVAL_MS = 50

/**
 * A worker that dies does not close its port, because the page holding the
 * database keeps the other end open. Silence is then the only sign: a living
 * worker speaks at least every {@link STREAM_ALIVE_INTERVAL_MS}.
 */
const SILENCE_CHECK_MS = STREAM_ALIVE_INTERVAL_MS + 2_000
const SILENT_CHECKS_BEFORE_RECONNECT = 2
const MAX_SILENT_RECONNECTS = 3

const isSettledSnapshot = (
  event: Extract<
    ChatStreamServerEvent,
    { type: typeof CHAT_STREAM_EVENT_TYPES.SNAPSHOT }
  >
) =>
  event.assistant?.done ||
  event.status === "completed" ||
  event.status === "failed" ||
  event.status === "cancelled"

/**
 * Framework-independent owner of one chat stream lifecycle.
 *
 * React supplies effects through callbacks, while this class exclusively owns
 * single-flight admission, ports, protocol parsing, reduction, reconnects and
 * cancellation. A stale port can never mutate the stream that replaced it.
 */
export class ChatStreamSession {
  private callbacks: ChatStreamSessionCallbacks
  private claim: ChatStreamClaim | null = null
  private unlockClaimedChat: (() => void) | undefined
  private active: ActiveStream | null = null

  constructor(
    private readonly dependencies: ChatStreamSessionDependencies,
    callbacks: ChatStreamSessionCallbacks = {}
  ) {
    this.callbacks = callbacks
  }

  updateCallbacks(callbacks: ChatStreamSessionCallbacks) {
    this.callbacks = callbacks
  }

  claimStream(): ChatStreamClaim | null {
    if (this.active || this.claim) return null
    this.claim = Symbol("chat-stream-claim")
    return this.claim
  }

  releaseStreamClaim(claim: ChatStreamClaim) {
    if (this.claim !== claim) return
    this.claim = null
    this.takeUnlock()?.()
  }

  /**
   * Extend a claim to every surface showing the chat, until it is released or
   * its answer ends. False when another surface holds the chat; the claim then
   * still has to be released.
   */
  async lockChat(claim: ChatStreamClaim, sessionId: string): Promise<boolean> {
    if (!this.dependencies.lockChat) return this.claim === claim
    const unlock = await this.dependencies.lockChat(sessionId)
    if (!unlock) return false
    if (this.claim !== claim) {
      unlock()
      return false
    }
    this.takeUnlock()?.()
    this.unlockClaimedChat = unlock
    return true
  }

  private takeUnlock() {
    const unlock = this.unlockClaimedChat
    this.unlockClaimedChat = undefined
    return unlock
  }

  start(
    options: ChatStreamStartOptions,
    suppliedClaim?: ChatStreamClaim
  ): boolean {
    if (this.active) {
      if (suppliedClaim) this.releaseStreamClaim(suppliedClaim)
      this.callbacks.onStartRejected?.(this.active.requestId)
      return false
    }

    const claim = suppliedClaim ?? this.claimStream()
    if (!claim || this.claim !== claim) {
      this.callbacks.onStartRejected?.(null)
      return false
    }
    this.claim = null

    const requestId =
      options.durableTurn?.submission.id || this.dependencies.createRequestId()
    const requestMessage: ChatStreamClientEvent = options.durableTurn
      ? {
          version: STREAM_PROTOCOL_VERSION,
          type: MESSAGE_KEYS.PROVIDER.START_TURN,
          payload: {
            start: {
              submission: options.durableTurn.submission,
              userMessageId: options.durableTurn.userMessageId
            },
            assistantMessageId: options.durableTurn.assistantMessageId
          }
        }
      : {
          version: STREAM_PROTOCOL_VERSION,
          type: MESSAGE_KEYS.PROVIDER.CHAT_WITH_MODEL,
          payload: {
            model: options.model,
            providerId: options.providerId,
            messages: options.messages,
            sessionId: options.sessionId,
            requestId,
            clientContextPrepared: options.clientContextPrepared,
            retrievalPolicy: options.retrievalPolicy
          }
        }
    const assistant = options.generatedMessage || {
      role: "assistant" as const,
      content: "",
      model: options.model
    }
    const active: ActiveStream = {
      requestId,
      options,
      requestMessage,
      durable: options.durableTurn !== undefined,
      followed: false,
      unlockChat: this.takeUnlock(),
      port: this.dependencies.connectPort(),
      state: makeStreamReducerState(assistant),
      settled: false,
      resumeAttempts: 0,
      heard: true,
      silentChecks: 0,
      silentReconnects: 0,
      renderCooling: false,
      renderDue: false
    }
    this.active = active
    this.callbacks.onActivityChange?.({ loading: true, streaming: false })
    this.callbacks.onAssistant?.(assistant, options)
    this.attach(active, active.port)
    this.watchForSilence(active)
    active.port.postMessage(requestMessage)
    return true
  }

  /**
   * Show a turn another chat surface started. The background answers with
   * everything written so far and then the live stream, so both surfaces end on
   * the same text. `generatedMessage` is the row as this surface last read it.
   */
  follow(
    turnId: string,
    options: ChatStreamStartOptions & { generatedMessage: ChatMessage }
  ): boolean {
    const claim = this.claimStream()
    if (!claim) return false
    this.claim = null
    const requestMessage: ChatStreamClientEvent = {
      version: STREAM_PROTOCOL_VERSION,
      type: MESSAGE_KEYS.PROVIDER.RECONNECT_STREAM,
      payload: { requestId: turnId, afterSeq: -1 }
    }
    const active: ActiveStream = {
      requestId: turnId,
      options,
      requestMessage,
      durable: true,
      followed: true,
      port: this.dependencies.connectPort(),
      state: makeStreamReducerState(options.generatedMessage),
      settled: false,
      resumeAttempts: 0,
      heard: true,
      silentChecks: 0,
      silentReconnects: 0,
      renderCooling: false,
      renderDue: false
    }
    this.active = active
    this.callbacks.onActivityChange?.({ loading: true, streaming: false })
    this.attach(active, active.port)
    this.watchForSilence(active)
    active.port.postMessage(requestMessage)
    return true
  }

  /** Stop showing a followed turn. The turn itself goes on. */
  unfollow() {
    if (this.active?.followed) this.finish(this.active)
  }

  stop(): boolean {
    const active = this.active
    if (!active) {
      this.callbacks.onStopWithoutActiveStream?.()
      this.callbacks.onActivityChange?.({ loading: false, streaming: false })
      return false
    }

    try {
      if (!active.state.assistant.done) {
        active.state = {
          ...active.state,
          assistant: { ...active.state.assistant, done: true }
        }
        this.render(active)
      }
      if (active.durable) this.dependencies.stopDurableTurn?.(active.requestId)
      active.port.postMessage({
        version: STREAM_PROTOCOL_VERSION,
        type: MESSAGE_KEYS.PROVIDER.STOP_GENERATION,
        payload: { requestId: active.requestId }
      })
      this.finish(active)
      return true
    } catch (error) {
      this.callbacks.onStopError?.(error)
      this.finish(active)
      return false
    }
  }

  private readonly handleMessage = (
    active: ActiveStream,
    sourcePort: ChatStreamPort,
    raw: unknown
  ) => {
    if (!this.isCurrent(active) || active.port !== sourcePort) return
    const parsed = parseChatStreamServerEvent(raw)
    if (!parsed.success) {
      this.callbacks.onInvalidEvent?.(parsed.error.issues.length)
      return
    }
    const event = parsed.data
    active.heard = true
    active.silentChecks = 0
    active.silentReconnects = 0
    if (event.type === CHAT_STREAM_EVENT_TYPES.ALIVE) return

    if (event.type === CHAT_STREAM_EVENT_TYPES.CONTEXT_WARNING) {
      this.callbacks.onWarning?.(event.payload)
      return
    }
    if (event.type === CHAT_STREAM_EVENT_TYPES.CONTEXT_PROGRESS) {
      /** Steps before the model is asked; from then on the reply reports its own. */
      if (active.state.started) return
      const { assistant } = active.state
      active.state = {
        ...active.state,
        assistant: {
          ...assistant,
          metrics: { ...assistant.metrics, activityEvents: event.events }
        }
      }
      this.render(active)
      return
    }
    if (
      event.type === CHAT_STREAM_EVENT_TYPES.CONTEXT_RESULT ||
      event.type === CHAT_STREAM_EVENT_TYPES.CONTEXT_ERROR ||
      event.type === MESSAGE_KEYS.BROWSER.SELECTION_ACTION_CHUNK ||
      event.type === MESSAGE_KEYS.BROWSER.SELECTION_ACTION_DONE ||
      event.type === MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR
    ) {
      return
    }
    if (event.type === CHAT_STREAM_EVENT_TYPES.SNAPSHOT) {
      if (!event.sequenceReset && event.seq < active.state.lastSeq) return
      if (event.assistant) {
        active.state = {
          ...makeStreamReducerState(event.assistant),
          ...(event.thinkingState
            ? { thinkingState: event.thinkingState }
            : {}),
          lastSeq: event.seq,
          started: Boolean(event.assistant.content || event.assistant.thinking)
        }
        this.render(active)
        if (active.state.started)
          this.callbacks.onActivityChange?.({ loading: true, streaming: true })
      } else {
        active.state = { ...active.state, lastSeq: event.seq }
        if (active.renderDue) this.render(active)
      }
      if (isSettledSnapshot(event)) {
        this.closeAnswer(active, event.status === "failed")
        this.finish(active)
      }
      return
    }

    const result: StreamReduction<ChatMessage> = reduceStreamEvent(
      active.state,
      event
    )
    active.state = result.state
    if (result.dropped) return
    if (result.justStarted) {
      this.callbacks.onActivityChange?.({ loading: true, streaming: true })
    }
    for (const token of result.tokens) this.callbacks.onToken?.(token)
    if (result.terminal) {
      this.callbacks.onTerminal?.(result.terminal, active.options)
      this.finish(active)
      return
    }
    if (result.changed) this.scheduleRender(active)
  }

  private render(active: ActiveStream) {
    active.renderDue = false
    this.callbacks.onAssistant?.(active.state.assistant, active.options)
  }

  /** Draws the first change at once and everything within the next interval together. */
  private scheduleRender(active: ActiveStream) {
    if (active.renderCooling) {
      active.renderDue = true
      return
    }
    active.renderCooling = true
    this.render(active)
    this.dependencies.schedule(() => {
      active.renderCooling = false
      if (active.renderDue && this.isCurrent(active))
        this.scheduleRender(active)
    }, RENDER_INTERVAL_MS)
  }

  private readonly handleDisconnect = (
    active: ActiveStream,
    disconnectedPort: ChatStreamPort
  ) => {
    if (!this.isCurrent(active) || active.port !== disconnectedPort) return
    const disconnectError = this.dependencies.getLastDisconnectError?.()
    if (disconnectError) this.callbacks.onDisconnectError?.(disconnectError)

    const awaitingConfirmation =
      active.state.assistant.metrics?.toolRuns?.some(
        (run) => run.status === "awaiting-confirmation"
      ) ?? false
    if (
      !active.state.assistant.done &&
      (active.durable || awaitingConfirmation) &&
      active.resumeAttempts < 3
    ) {
      active.resumeAttempts += 1
      this.detach(active, disconnectedPort)
      this.dependencies.schedule(() => this.reconnect(active), 250)
      return
    }

    this.closeAnswer(active, true)
    this.finish(active, false)
  }

  /** The turn is over, so an answer nobody finished must stop looking busy. */
  private closeAnswer(active: ActiveStream, interrupted: boolean) {
    const { assistant } = active.state
    if (assistant.done) return
    active.state = {
      ...active.state,
      assistant: {
        ...assistant,
        done: true,
        ...(interrupted
          ? { metrics: { ...assistant.metrics, interrupted: true } }
          : {})
      }
    }
    this.render(active)
  }

  private watchForSilence(active: ActiveStream) {
    if (!active.durable) return
    active.stopWatching = this.dependencies.watch?.(() => {
      if (!this.isCurrent(active)) return
      if (active.heard) {
        active.heard = false
        active.silentChecks = 0
        return
      }
      active.silentChecks += 1
      if (active.silentChecks < SILENT_CHECKS_BEFORE_RECONNECT) return
      active.silentChecks = 0
      const deadPort = active.port
      this.detach(active, deadPort)
      if (active.silentReconnects >= MAX_SILENT_RECONNECTS) {
        this.closeAnswer(active, true)
        this.finish(active)
        return
      }
      active.silentReconnects += 1
      deadPort.disconnect()
      this.reconnect(active)
    }, SILENCE_CHECK_MS)
  }

  private reconnect(active: ActiveStream) {
    if (!this.isCurrent(active) || active.state.assistant.done) return
    if (!active.durable) {
      active.state = { ...active.state, lastSeq: -1 }
    }
    const port = this.dependencies.connectPort()
    active.port = port
    this.attach(active, port)
    port.postMessage(
      active.durable
        ? {
            version: STREAM_PROTOCOL_VERSION,
            type: MESSAGE_KEYS.PROVIDER.RECONNECT_STREAM,
            payload: {
              requestId: active.requestId,
              afterSeq: active.state.lastSeq
            }
          }
        : active.requestMessage
    )
  }

  private attach(active: ActiveStream, port: ChatStreamPort) {
    const messageListener = (message: unknown) =>
      this.handleMessage(active, port, message)
    active.messageListener = messageListener
    port.addMessageListener(messageListener)
    const disconnectListener = () => this.handleDisconnect(active, port)
    active.disconnectListener = disconnectListener
    port.addDisconnectListener(disconnectListener)
  }

  private detach(active: ActiveStream, port: ChatStreamPort) {
    if (active.messageListener) {
      port.removeMessageListener(active.messageListener)
      active.messageListener = undefined
    }
    if (active.disconnectListener) {
      port.removeDisconnectListener(active.disconnectListener)
      active.disconnectListener = undefined
    }
  }

  private finish(active: ActiveStream, disconnect = true) {
    if (!this.isCurrent(active)) return
    active.settled = true
    active.stopWatching?.()
    this.detach(active, active.port)
    if (disconnect) active.port.disconnect()
    this.active = null
    active.unlockChat?.()
    this.callbacks.onActivityChange?.({ loading: false, streaming: false })
  }

  private isCurrent(active: ActiveStream) {
    return this.active === active && !active.settled
  }
}
