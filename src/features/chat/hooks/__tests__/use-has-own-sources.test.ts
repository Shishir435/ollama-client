import { renderHook, waitFor } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ policy: vi.fn(), sessionId: "a" }))
vi.mock("@/application/context/retrieval-policy", async (original) => ({
  ...(await original<object>()),
  resolveRetrievalPolicy: mocks.policy
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  useChatContextSwitch: () => [true]
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  useChatSessions: () => ({ currentSessionId: mocks.sessionId })
}))
vi.mock("@/features/workspaces/store", () => ({
  useWorkspace: () => undefined
}))
vi.mock("@/hooks/use-setting", () => ({ useSetting: () => ["default"] }))

const vectors = vi.hoisted(() => ({ changed: () => {} }))
vi.mock("@/lib/embeddings/vector-change-signal", () => ({
  onVectorChangeElsewhere: (listener: () => void) => {
    vectors.changed = listener
    return () => undefined
  }
}))

import type { ChatMessage } from "@/types"
import { useHasOwnSources } from "../use-has-own-sources"

const message = (id: number, content = ""): ChatMessage => ({
  id,
  role: "user",
  content
})

beforeEach(() => {
  mocks.sessionId = "a"
  mocks.policy.mockReset().mockResolvedValue({ fileIds: [] })
})

it("asks again for a new message, not for every word of an answer", async () => {
  const { result, rerender } = renderHook(
    ({ messages }) => useHasOwnSources(messages),
    { initialProps: { messages: [message(1)] } }
  )
  expect(result.current).toBeUndefined()
  await waitFor(() => expect(result.current).toBe(false))
  rerender({ messages: [message(1, "more")] })
  expect(mocks.policy).toHaveBeenCalledOnce()

  mocks.policy.mockResolvedValue({ fileIds: ["f"] })
  rerender({ messages: [message(1), message(2)] })
  await waitFor(() => expect(result.current).toBe(true))
})

it("never carries the answer over to another chat", async () => {
  const { result, rerender } = renderHook(() => useHasOwnSources([]))
  await waitFor(() => expect(result.current).toBe(false))
  mocks.sessionId = "b"
  mocks.policy.mockResolvedValue({ fileIds: [], knowledgeSetId: "papers" })
  rerender()
  expect(result.current).toBeUndefined()
  await waitFor(() => expect(result.current).toBe(true))
})

it("notices a file removed in the library, once for many changes", async () => {
  mocks.policy.mockResolvedValue({ fileIds: ["f"] })
  const { result } = renderHook(() => useHasOwnSources([]))
  await waitFor(() => expect(result.current).toBe(true))
  mocks.policy.mockResolvedValue({ fileIds: [] })
  vectors.changed()
  vectors.changed()
  await waitFor(() => expect(result.current).toBe(false))
  expect(mocks.policy).toHaveBeenCalledTimes(2)
})
