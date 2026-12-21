import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  saved: vi.fn()
}))

vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: { call: mocks.call }
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  contextSwitchesSaved: mocks.saved
}))

import { useToolTokenEstimate } from "../use-tool-token-estimate"

it("asks the worker only after pending context switches are saved", async () => {
  let save!: () => void
  mocks.saved.mockReturnValue(new Promise<void>((resolve) => (save = resolve)))
  mocks.call.mockResolvedValue({ toolTokens: 5 })
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )

  const { result } = renderHook(
    () =>
      useToolTokenEstimate("m", "p", "s", "scope", {
        files: ["f1"],
        groundedOnlyMode: false
      }),
    { wrapper }
  )

  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(mocks.call).not.toHaveBeenCalled()
  save()
  await waitFor(() => expect(result.current).toEqual({ toolTokens: 5 }))
  expect(mocks.call.mock.calls[0][1]).toEqual({
    modelId: "m",
    providerId: "p",
    sessionId: "s",
    files: ["f1"],
    groundedOnlyMode: false
  })
})
