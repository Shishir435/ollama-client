import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { call, summaryPageIssue } = vi.hoisted(() => ({
  call: vi.fn(),
  summaryPageIssue: vi.fn()
}))
vi.mock("@/features/chat/lib/summary-page", () => ({ summaryPageIssue }))
vi.mock("@/protocol/extension-client", () => ({ extensionRpcClient: { call } }))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  contextSwitchesSaved: () => Promise.resolve()
}))

import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { PRIMED_FOR_MS } from "@/lib/prompt-priming"
import { usePromptPriming } from "../use-prompt-priming"

const request = {
  modelId: "llama3",
  messageIds: [1, 2],
  groundedOnlyMode: false
}
type Props = { input: string; request: typeof request | null }

const start = (initialProps: Props) => {
  const typed = ({ input }: Props) => chatInputStore.setState({ input })
  typed(initialProps)
  const hook = renderHook((props: Props) => usePromptPriming(props.request), {
    initialProps
  })
  return {
    ...hook,
    rerender: (props: Props) => {
      act(() => typed(props))
      hook.rerender(props)
    }
  }
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const signalOf = (index: number): AbortSignal =>
  call.mock.calls[index][2].signal

describe("usePromptPriming", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    call.mockReset().mockResolvedValue({ primed: true })
    summaryPageIssue.mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => vi.useRealTimers())

  it("waits for a pause, and sends nothing the user typed", async () => {
    const { rerender } = start({ input: "secret", request })
    await wait(400)
    rerender({ input: "secret draft", request })
    await wait(400)
    expect(call).not.toHaveBeenCalled()
    await wait(300)
    expect(call).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(call.mock.calls)).not.toContain("secret")
  })

  it("reads a staged page only when a send would take it", async () => {
    const withPage = {
      ...request,
      sessionId: "s1",
      page: {
        documents: [{ id: "9", title: "Report", content: "private" }],
        text: "private",
        maxTabContextChars: 100,
        maxRagContextChars: 100
      }
    }
    const url = "https://example.com/report"
    chatInputStore.setState({ input: "hello" })
    summaryPageIssue.mockResolvedValueOnce("chat_off")
    const refused = renderHook(() => usePromptPriming(withPage, url))
    await wait(700)
    expect(summaryPageIssue).toHaveBeenCalledWith("s1", url)
    expect(call).not.toHaveBeenCalled()
    refused.unmount()

    renderHook(() => usePromptPriming(withPage, url))
    await wait(700)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it("reads once while the user keeps typing", async () => {
    const { rerender } = start({ input: "a", request })
    await wait(700)
    rerender({ input: "ab", request: { ...request } })
    await wait(700)
    expect(call).toHaveBeenCalledTimes(1)
    expect(signalOf(0).aborted).toBe(false)
  })

  it.each([
    ["sent", { input: "hello", request: null }],
    ["cleared", { input: "", request }],
    [
      "moved to another chat",
      { input: "hello", request: { ...request, messageIds: [9] } }
    ]
  ])("stops when the draft is %s", async (_name, next) => {
    const { rerender } = start({ input: "hello", request })
    await wait(700)
    rerender(next)
    expect(signalOf(0).aborted).toBe(true)
  })

  it("reads again for a draft typed for longer than the server remembers", async () => {
    const { rerender } = start({ input: "a", request })
    await wait(700)
    await wait(PRIMED_FOR_MS - 1000)
    rerender({ input: "ab", request })
    await wait(700)
    expect(call).toHaveBeenCalledTimes(1)

    rerender({ input: "abc", request })
    await wait(700)
    expect(call).toHaveBeenCalledTimes(2)
    rerender({ input: "abcd", request })
    await wait(700)
    expect(call).toHaveBeenCalledTimes(2)
  })

  it("lets the server forget a draft nobody is typing in", async () => {
    start({ input: "a", request })
    await wait(PRIMED_FOR_MS * 5)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it("waits for a new pause after the draft was cleared", async () => {
    const { rerender } = start({ input: "hello", request })
    await wait(700)
    rerender({ input: "", request })
    rerender({ input: "again", request })
    expect(call).toHaveBeenCalledTimes(1)
    await wait(700)
    expect(call).toHaveBeenCalledTimes(2)
  })
})
