/**
 * Ollama forgets a model after five idle minutes unless told otherwise, and
 * what it read with it. A draft still being typed after this is read again.
 */
export const PRIMED_FOR_MS = 4 * 60_000
