import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChatMessage } from "@/types"

vi.mock("@/lib/browser-api", () => ({ browser: { storage: {} } }))

import {
  rememberSentContext,
  resetSentContextForTests,
  reuseSentContext
} from "../sent-context"

const reader = {
  sessionId: "chat",
  providerId: "ollama",
  model: "gemma"
} as Parameters<typeof reuseSentContext>[1]
const RULE = "Use only the <doc> blocks.\n\n"
const DOCS = `<doc id="doc-1">\n${"The fox is red. ".repeat(40)}\n</doc>`
const END = "\n\n---\n\n"

const chat = (): ChatMessage[] => [
  { id: 1, role: "user", content: "What is this?" },
  { id: 2, role: "assistant", content: "A fox." },
  { id: 3, role: "user", content: "Ok, and that?" },
  { id: 4, role: "assistant", content: "Yes." },
  { id: 5, role: "user", content: "Which colour?" }
]

describe("reuseSentContext", () => {
  beforeEach(() => resetSentContextForTests())

  it("puts the text back at the question that had it", async () => {
    await rememberSentContext(reader, 1, RULE + DOCS + END)
    const messages = chat()
    const left = await reuseSentContext(messages, reader, RULE + DOCS + END)
    expect(messages[0].content).toBe(`${RULE}${DOCS}${END}What is this?`)
    expect(left).not.toContain("The fox")
  })

  it("leaves out a memory the request no longer brings", async () => {
    const memory = "\n\n<memory>Sold the boat.</memory>"
    await rememberSentContext(reader, 1, RULE + DOCS + memory + END)
    const messages = chat()
    await reuseSentContext(messages, reader, RULE + DOCS + END)
    expect(messages[0].content).toBe(`${RULE}${DOCS}${END}What is this?`)
  })

  it("leaves out a page that stood between as plain text", async () => {
    await rememberSentContext(reader, 1, RULE + DOCS + END)
    await rememberSentContext(reader, 3, `Title: Bank\nBalance 48,215${END}`)
    const messages = chat()
    await reuseSentContext(messages, reader, RULE + DOCS + END)
    expect(messages[2].content).toBe("Ok, and that?")
  })

  it("repeats the pointer an earlier follow-up had, without its extras", async () => {
    await rememberSentContext(reader, 1, RULE + DOCS + END)
    const first = chat().slice(0, 3)
    const pointer = await reuseSentContext(first, reader, RULE + DOCS + END)
    const extra = pointer.replace(END, `\n\nBalance 48,215${END}`)
    await rememberSentContext(reader, 3, extra)
    const messages = chat()
    await reuseSentContext(messages, reader, RULE + DOCS + END)
    expect(messages[2].content).toBe(`${pointer}Ok, and that?`)
  })
})
