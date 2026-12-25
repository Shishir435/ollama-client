import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock("@/protocol/extension-client", () => ({ extensionRpcClient: { call } }))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  contextSwitchesSaved: () => Promise.resolve()
}))

import { usePromptPriming } from "../use-prompt-priming"

const request = {
  modelId: "llama3",
  messageIds: [1, 2],
  groundedOnlyMode: false
}
type Props = { input: string; request: typeof request | null }

const start = (initialProps: Props) =>
  renderHook((props: Props) => usePromptPriming(props.input, props.request), {
    initialProps
  })
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const signalOf = (index: number): AbortSignal =>
  call.mock.calls[index][2].signal

describe("usePromptPriming", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    call.mockReset().mockResolvedValue({ primed: true })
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
