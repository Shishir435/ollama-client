/**
 * An id for a tool call the server sent without one. It must never repeat: a
 * later call with the same id would be taken for one the user has already
 * answered, and its approval would not be asked for.
 */
export const createToolCallId = (): string =>
  `call_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
