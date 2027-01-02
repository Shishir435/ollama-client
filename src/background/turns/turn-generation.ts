import {
  makeStreamReducerState,
  reduceStreamEvent,
  type StreamReducerState,
  type StreamTerminal
} from "@ollama-client/runtime-core/chat-stream-reducer"
import {
  DurableTurnGenerationError,
  failureForTurn,
  partialForTurn
} from "@/application/turns/turn-contract"
import type {
  TurnGenerationInput,
  TurnGenerationOwner
} from "@/application/turns/turn-service"
import { handleChatWithModel } from "@/background/handlers/handle-chat-with-model"
import { showAnswerBadge } from "@/background/lib/answer-badge"
import { withoutAgentResults } from "@/background/lib/conversation-history"
import { pagesJustRead } from "@/background/lib/tool-turn-context"
import { makeAssistantWriter } from "@/background/turns/assistant-writer"
import { turnWritesHeld } from "@/background/turns/turn-execution"
import {
  forwardTurn,
  setTurnRuntimeSnapshot
} from "@/background/turns/turn-observers"
import { MESSAGE_KEYS } from "@/lib/constants"
import { isAbortError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import {
  appendMessage,
  getMessage,
  getSession,
  updateMessage,
  updateMessageWithImages
} from "@/lib/repositories/chat-history"
import {
  CHAT_STREAM_EVENT_TYPES,
  parseChatStreamServerEvent
} from "@/protocol/streams"
import type { ChatMessage, ChatStreamSink, ChatWithModelMessage } from "@/types"

export const persistAssistant = async (
  assistantMessageId: number,
  assistant: ChatMessage
): Promise<number> => {
  if (turnWritesHeld()) return 0
  const updates = {
    content: assistant.content,
    thinking: assistant.thinking,
    replayArtifact: assistant.replayArtifact,
    metrics: assistant.metrics,
    done: assistant.done,
    error: assistant.error
  }
  return assistant.images
    ? updateMessageWithImages(assistantMessageId, updates, assistant.images)
    : updateMessage(assistantMessageId, updates)
}

type WrittenAnswer = Pick<ChatMessage, "content" | "thinking">

/** The text the row already holds, unless it is the account of a failure. */
const writtenAnswer = async (
  assistantMessageId: number
): Promise<WrittenAnswer | undefined> => {
  try {
    const row = await getMessage(assistantMessageId)
    return row?.content.trim() && !row.error
      ? { content: row.content, thinking: row.thinking }
      : undefined
  } catch {
    return undefined
  }
}

/**
 * A turn taken up again after its worker died starts over. Until the new answer
 * has text of its own, the old one stays: blanked first, it was lost for good
 * when the second try failed.
 */
const keepingWritten = (
  message: ChatMessage,
  written: WrittenAnswer | undefined
): ChatMessage =>
  written && !message.content.trim()
    ? {
        ...message,
        content: written.content,
        thinking: message.thinking || written.thinking
      }
    : message

/**
 * Record a failed turn on its assistant row.
 *
 * The structured failure is used whenever generation produced one; the generic
 * text is the last resort for a turn that died before the stream said anything
 * — a context build that threw, a worker lost mid-claim.
 *
 * Text the model had already written stays the body, with its reasoning and
 * metrics; the failure rides in `error`. Overwriting the body with the failure
 * text lost the partial answer, and with it "Continue", once the chat reopened.
 */
export const persistTurnFailure = async (
  assistantMessageId: number | undefined,
  model: string,
  error: unknown
): Promise<void> => {
  if (assistantMessageId === undefined || turnWritesHeld()) return
  /** Stopped, for example while still searching: nothing failed, so say nothing. */
  if (isAbortError(error)) {
    await updateMessage(assistantMessageId, { done: true }).catch(
      () => undefined
    )
    return
  }
  const failure = failureForTurn(error)
  const partial = partialForTurn(error)
  const fallback = "Turn failed before completion."
  const recorded = failure ?? { status: 0, userMessage: fallback }
  if (partial) {
    await persistAssistant(assistantMessageId, {
      ...partial,
      /**
       * Opaque reasoning blocks from a stream that broke part-way may be cut
       * mid-signature; replaying one can make the provider refuse the next
       * turn, so a failed turn replays as text only.
       */
      replayArtifact: undefined,
      role: "assistant",
      content: partial.content,
      done: true,
      model,
      error: recorded
    }).catch(() => undefined)
    return
  }
  /**
   * No text to keep, but the row may already hold this turn's tool runs and
   * reasoning. Write only what changes: an undefined field would clear the
   * stored one, and the Retry guard reads `metrics.toolRuns` from that row.
   * The replay artifact is the exception, cleared for the reason above.
   */
  const silent =
    error instanceof DurableTurnGenerationError ? error.partial : undefined
  /** An earlier worker may have written half the answer before this run failed. */
  const kept = await writtenAnswer(assistantMessageId)
  await updateMessage(assistantMessageId, {
    ...(kept
      ? {}
      : { content: failure?.userMessage || failure?.message || fallback }),
    done: true,
    error: recorded,
    ...(silent?.metrics ? { metrics: silent.metrics } : {}),
    ...(silent?.thinking ? { thinking: silent.thinking } : {}),
    replayArtifact: undefined
  }).catch(() => undefined)
}

/**
 * Both helpers below are module-level on purpose. A closure created inside the
 * generation function shares one scope with the whole submission — the prior
 * conversation, file text and page bodies — so any of them still pending when
 * the turn ends keeps all of it alive. Message indexing can run long after the
 * reply, which held a copy of every recent turn's history for as long as it ran.
 */
const assistantWriterFor =
  (assistantMessageId: number) => (message: ChatMessage) =>
    persistAssistant(assistantMessageId, message)

const resumeIndexingAfterTurn = (): void => {
  void import("@/application/embeddings/message-indexer")
    .then(({ resumeMessageIndexing }) => resumeMessageIndexing())
    .catch((error) =>
      logger.warn("Message indexing will resume at startup", "TurnGeneration", {
        error
      })
    )
}

/**
 * Provider invocation, stream reduction, and assistant persistence.
 *
 * The chat handler is reused rather than reimplemented so a durable turn and a
 * legacy port-driven chat take the same provider path — tools, retries, abort
 * scope and all. The difference is only where events land: this sink reduces
 * them into durable state instead of shipping them to a panel, and forwards a
 * copy to whichever observers happen to be attached.
 */
export const makeGenerationOwner = (): TurnGenerationOwner => ({
  start: async ({
    submission,
    context,
    userMessageId,
    assistantMessageId
  }: TurnGenerationInput) => {
    const metrics: ChatMessage["metrics"] = {
      ...context.result.promptContextStats,
      ...(context.result.ragSources
        ? {
            ragSources: context.result.ragSources.sources,
            ragQuery: context.result.ragSources.query
          }
        : {})
    }
    const assistant: ChatMessage = {
      role: "assistant",
      content: "",
      done: false,
      model: submission.model,
      metrics
    }
    const resolvedAssistantId =
      assistantMessageId ??
      (await appendMessage(
        {
          ...assistant,
          sessionId: submission.sessionId,
          parentId: userMessageId
        },
        [],
        (await getSession(submission.sessionId)) ?? undefined
      ))

    const written =
      assistantMessageId === undefined
        ? undefined
        : await writtenAnswer(assistantMessageId)
    await persistAssistant(
      resolvedAssistantId,
      keepingWritten(assistant, written)
    )
    const { usedContextChunks } = context.result.promptContextStats
    /** A page read without a search has no passages, and is a source all the same. */
    if (context.result.ragSources || usedContextChunks.length) {
      forwardTurn(submission.id, {
        version: 1,
        type: CHAT_STREAM_EVENT_TYPES.RAG_SOURCES,
        payload: context.result.ragSources ?? {
          sources: usedContextChunks.map(({ excerpt, ...chunk }) => ({
            ...chunk,
            content: excerpt
          })),
          query: submission.request.userMessage.content
        }
      })
    }

    if (context.result.promptContextStats.insufficientContext) {
      const message = {
        ...assistant,
        content: "Insufficient page context.",
        done: true
      }
      await persistAssistant(resolvedAssistantId, message)
      setTurnRuntimeSnapshot(submission.id, {
        assistant: message,
        thinkingState: makeStreamReducerState(message).thinkingState,
        seq: 0
      })
      forwardTurn(submission.id, {
        version: 1,
        type: CHAT_STREAM_EVENT_TYPES.CHUNK,
        seq: 0,
        delta: message.content,
        done: true
      })
      void showAnswerBadge()
      return {
        outcome: "completed",
        userMessageId,
        assistantMessageId: resolvedAssistantId
      }
    }

    const messages = [
      ...withoutAgentResults(submission.request.context.messages),
      {
        ...submission.request.userMessage,
        id: userMessageId,
        content: context.result.contentWithRAG
      }
    ]
    let state: StreamReducerState<ChatMessage> = makeStreamReducerState({
      ...assistant,
      id: resolvedAssistantId
    })
    const completion: {
      terminal?: StreamTerminal<ChatMessage>
      aborted: boolean
    } = {
      aborted: false
    }
    const persistence = makeAssistantWriter(
      assistantWriterFor(resolvedAssistantId)
    )

    const receive = (raw: unknown) => {
      const parsed = parseChatStreamServerEvent(raw)
      if (
        parsed.success &&
        parsed.data.type === CHAT_STREAM_EVENT_TYPES.CONTEXT_WARNING
      ) {
        forwardTurn(submission.id, parsed.data)
        return
      }
      if (
        !parsed.success ||
        (parsed.data.type !== CHAT_STREAM_EVENT_TYPES.CHUNK &&
          parsed.data.type !== CHAT_STREAM_EVENT_TYPES.RAG_SOURCES)
      ) {
        return
      }
      const message = parsed.data
      /**
       * It ends with no text of its own, so the old text is the answer again. A
       * panel that followed this try was sent it blank, and gets it back here.
       */
      if (
        written &&
        message.type === CHAT_STREAM_EVENT_TYPES.CHUNK &&
        (message.error || message.aborted) &&
        !state.assistant.content.trim()
      )
        receive({
          version: 1,
          type: CHAT_STREAM_EVENT_TYPES.CHUNK,
          prepend: written.content,
          ...(written.thinking && !state.assistant.thinking
            ? { thinkingDelta: written.thinking }
            : {})
        })
      const reduction = reduceStreamEvent(state, message)
      state = reduction.state
      if (!reduction.dropped) {
        setTurnRuntimeSnapshot(submission.id, {
          assistant: state.assistant,
          thinkingState: state.thinkingState,
          seq: state.lastSeq
        })
      }
      if (!reduction.dropped && (reduction.changed || reduction.terminal)) {
        const durableAssistant =
          reduction.terminal?.type === "error"
            ? {
                ...reduction.terminal.partial,
                content:
                  reduction.terminal.partial.content ||
                  reduction.terminal.error.userMessage ||
                  reduction.terminal.error.message,
                done: true,
                error: reduction.terminal.error
              }
            : reduction.terminal
              ? state.assistant
              : keepingWritten(state.assistant, written)
        persistence.schedule(durableAssistant)
      }
      if (reduction.terminal) completion.terminal = reduction.terminal
      if (message.type === CHAT_STREAM_EVENT_TYPES.CHUNK && message.aborted) {
        completion.aborted = true
      }
      forwardTurn(submission.id, message)
    }

    const sink: ChatStreamSink = {
      name: MESSAGE_KEYS.PROVIDER.STREAM_RESPONSE,
      abortScopeKey: submission.id,
      postMessage: receive
    }
    const chatMessage: ChatWithModelMessage = {
      version: 1,
      type: MESSAGE_KEYS.PROVIDER.CHAT_WITH_MODEL,
      payload: {
        model: submission.model,
        providerId: submission.providerId,
        messages,
        userText: submission.request.userMessage.content,
        sessionId: submission.sessionId,
        requestId: submission.id,
        clientContextPrepared: true,
        retrievalPolicy: context.result.retrievalPolicy,
        ...(submission.request.context.browserTabId !== undefined
          ? { browserTabId: submission.request.context.browserTabId }
          : {}),
        pages: pagesJustRead(submission.request.context, submission.createdAt),
        ...(context.result.pageSummary
          ? { pageSummary: context.result.pageSummary }
          : {})
      }
    }

    try {
      await handleChatWithModel(chatMessage, sink, () => false)
    } finally {
      await persistence.flush()
    }

    if (!completion.terminal) {
      throw new Error("Generation ended without a terminal result")
    }
    if (completion.terminal.type === "error") {
      // The stream already produced a structured failure with a status, kind,
      // message key and incident id. Rebuilding an Error from its text threw
      // all of that away, which is why a provider 500 reached the bubble as a
      // bare "Turn failed before completion."
      throw new DurableTurnGenerationError(
        completion.terminal.error,
        completion.terminal.partial
      )
    }
    if (!completion.aborted) {
      resumeIndexingAfterTurn()
      void showAnswerBadge()
    }
    return {
      outcome: completion.aborted ? "cancelled" : "completed",
      userMessageId,
      assistantMessageId: resolvedAssistantId
    }
  }
})
