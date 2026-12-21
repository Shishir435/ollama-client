import { isLocalRequestBudgetFailure } from "@/features/chat/lib/error-recovery-actions"
import { textTokens } from "@/lib/prompt-budget"
import type { ChatMessage } from "@/types"

type Line = Pick<ChatMessage, "role" | "content" | "error">

const OMITTED_MARKER = "[earlier messages omitted]"

/** An editable, offline extract. Keep the opening goal and recent decisions.
 * Never ask the model to summarize a prompt that is already too large. */
export const compactConversation = (messages: Line[], budget: number) => {
  const lines = messages.filter(
    (m) =>
      (m.role === "user" || m.role === "assistant") &&
      m.content.trim() &&
      /** That row holds the app's own "too long" notice, not an answer. */
      !isLocalRequestBudgetFailure(m.error)
  )
  const picked: string[] = []
  let count = 0
  let left = lines.length > 1 ? budget - textTokens(OMITTED_MARKER) - 2 : budget
  for (const index of [
    0,
    ...lines
      .slice(1)
      .map((_, i) => i + 1)
      .reverse()
  ]) {
    const message = lines[index]
    if (!message || left < 18) break
    const cap = Math.min(left - 2, Math.max(20, Math.floor(budget / 4)), 360)
    const prefix = message.role + ": "
    const value = Array.from(
      message.content
        .slice(0, cap * 4)
        .replace(/\s+/g, " ")
        .trim()
    )
    let low = 0,
      high = value.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (textTokens(prefix + value.slice(0, mid).join("") + "…") <= cap)
        low = mid
      else high = mid - 1
    }
    const line =
      prefix +
      value.slice(0, low).join("") +
      (low < value.length || message.content.length > cap * 4 ? "…" : "")
    left -= textTokens(line) + 2
    picked.splice(index === 0 ? 0 : 1, 0, line)
    count++
  }
  if (count > 0 && count < lines.length) picked.splice(1, 0, OMITTED_MARKER)
  return picked.join("\n")
}

/** Fetch only ancestors on the displayed branch, including unloaded pages. */
export async function compactBranch(
  sessionId: string,
  messages: ChatMessage[],
  budget: number
) {
  const { getMessageAncestorPage } =
    await import("@/lib/repositories/chat-history")
  const pages: Line[][] = [messages.filter((m) => !m.metrics?.permissionNotice)]
  const seen = new Set<string>()
  let parent = messages[0]?.parentId
  while (parent != null) {
    if (seen.has(String(parent))) throw new Error("Invalid conversation path")
    seen.add(String(parent))
    const page = await getMessageAncestorPage(sessionId, parent, 100)
    if (!page.length) throw new Error("Missing conversation path")
    pages.push(page.filter((m) => !m.metrics?.permissionNotice))
    parent = page[0].parentId
  }
  return compactConversation(pages.reverse().flat(), budget)
}
