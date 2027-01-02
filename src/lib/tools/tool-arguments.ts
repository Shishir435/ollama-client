import type { ToolCall } from "./types"

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * The argument object of a call, from whatever a provider sent for it: an
 * object, JSON text, or JSON text encoded twice. A call that sent nothing takes
 * no arguments. Anything else is flagged rather than passed on as `{}`, since
 * running a tool on defaults the model never chose is worse than an error.
 */
export const readToolArguments = (
  raw: unknown
): Pick<ToolCall, "arguments" | "argumentsUnreadable"> => {
  let value = raw
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    if (!value.trim()) return { arguments: {} }
    value = parseJson(value)
    if (value === undefined) return { arguments: {}, argumentsUnreadable: true }
  }
  if (value === undefined || value === null) return { arguments: {} }
  const object = asObject(value)
  return object
    ? { arguments: object }
    : { arguments: {}, argumentsUnreadable: true }
}
