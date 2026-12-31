/** Version shared by every typed streaming envelope. */
export const STREAM_PROTOCOL_VERSION = 1 as const

/** Stable server event identifiers for chat and context streams. */
export const CHAT_STREAM_EVENT_TYPES = {
  CHUNK: "chat_chunk",
  RAG_SOURCES: "rag_sources",
  CONTEXT_PROGRESS: "context_progress",
  CONTEXT_WARNING: "context_warning",
  CONTEXT_RESULT: "context_result",
  CONTEXT_ERROR: "context_error",
  SNAPSHOT: "stream_snapshot",
  ALIVE: "stream_alive"
} as const

/** How often a worker says it is still there on an open chat stream. */
export const STREAM_ALIVE_INTERVAL_MS = 10_000

/** Stable client/server event identifiers for model-pull streams. */
export const MODEL_PULL_EVENT_TYPES = {
  START: "model_pull_start",
  CANCEL: "model_pull_cancel",
  PROGRESS: "model_pull_progress",
  COMPLETE: "model_pull_complete",
  ERROR: "model_pull_error"
} as const
