/**
 * Extractor for the non-native tool-call protocol (see
 * `non-native-tool-protocol.ts`). Given the accumulated plain-text output of one
 * model turn, it pulls out every `<tool_call>{json}</tool_call>` block, parses
 * it into the same normalized `ToolCall` shape the native path produces, and
 * returns the user-visible text with those blocks removed.
 *
 * It is deliberately forgiving of the mistakes local models make: an optional
 * markdown fence inside the block, and non-object / malformed arguments (dropped
 * to `{}` rather than throwing). Malformed blocks are skipped, not fatal.
 */
import type { ToolCall } from "../types"

/**
 * Non-greedy so adjacent blocks don't merge; `[\s\S]` to span newlines.
 * Built fresh per use: a shared `g`-flagged regex carries mutable `lastIndex`
 * state across calls, which is easy to break when extending these functions.
 */
const toolCallPattern = () => /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g
/** A call begun but never closed, told from prose about the tag by its brace. */
const UNFINISHED_CALL_PATTERN = /<tool_call>\s*(?:```(?:json)?\s*)?\{[\s\S]*$/
const CODE_FENCE_PATTERN = /^```(?:json)?\s*([\s\S]*?)\s*```$/

export interface NonNativeParseResult {
  /** Normalized tool calls in document order (empty when none/all malformed). */
  toolCalls: ToolCall[]
  /** The turn text with all `<tool_call>` blocks stripped, trimmed. */
  cleanedText: string
}

const parseBlockBody = (
  raw: string
): { name?: unknown; arguments?: unknown } | null => {
  let text = raw.trim()
  const fenced = CODE_FENCE_PATTERN.exec(text)
  if (fenced?.[1]) text = fenced[1].trim()
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as { name?: unknown; arguments?: unknown })
      : null
  } catch {
    return null
  }
}

const toArguments = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/**
 * Returns true if the text contains at least one complete `<tool_call>` block —
 * a cheap pre-check so the loop can decide whether to parse.
 */
export const hasNonNativeToolCall = (text: string): boolean =>
  toolCallPattern().test(text)

const REASONING_TAG = "(?:think|thinking|reasoning)"
const FINISHED_REASONING = new RegExp(
  `<${REASONING_TAG}>[\\s\\S]*?</${REASONING_TAG}>`,
  "g"
)
const OPEN_REASONING = new RegExp(`<${REASONING_TAG}>[\\s\\S]*$`)

const blank = (block: string): string => " ".repeat(block.length)

/**
 * The text with its reasoning blanked out, every position kept. A model weighs
 * up calls while it reasons, and those are not calls it made.
 *
 * Reasoning that never ends is kept by default: some models forget the closing
 * tag and make their real call inside it.
 */
export const withoutReasoning = (
  text: string,
  { unfinished = false }: { unfinished?: boolean } = {}
): string => {
  const kept = text.replace(FINISHED_REASONING, blank)
  return unfinished ? kept.replace(OPEN_REASONING, blank) : kept
}

/** What a reader should see of `text` when none of its calls could be read. */
export const withoutCallMarkup = (text: string): string =>
  text.replace(toolCallPattern(), "").replace(UNFINISHED_CALL_PATTERN, "")

export const parseNonNativeToolCalls = (text: string): NonNativeParseResult => {
  const toolCalls: ToolCall[] = []
  let index = 0

  for (const match of withoutReasoning(text).matchAll(toolCallPattern())) {
    const parsed = parseBlockBody(match[1] ?? "")
    if (
      !parsed ||
      typeof parsed.name !== "string" ||
      parsed.name.length === 0
    ) {
      continue
    }
    toolCalls.push({
      id: `${parsed.name}_${index}`,
      name: parsed.name,
      arguments: toArguments(parsed.arguments)
    })
    index++
  }

  const cleanedText = text.replace(toolCallPattern(), "").trim()
  return { toolCalls, cleanedText }
}
