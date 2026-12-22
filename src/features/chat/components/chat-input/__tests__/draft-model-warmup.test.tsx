import { act, render } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"

const { call } = vi.hoisted(() => ({
  call: vi.fn().mockResolvedValue({ warmed: true, unloadedPrevious: false })
}))
vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: { call }
}))
vi.mock("@/features/model/hooks/use-selected-model-capabilities", () => ({
  useSelectedModelCapabilities: () => ({
    modelRef: { providerId: "ollama", modelId: "llama3" }
  })
}))

import { DraftModelWarmup } from "../draft-model-warmup"

const type = (input: string) =>
  act(() => chatInputStore.getState().setInput(input))

describe("DraftModelWarmup", () => {
  beforeEach(() => {
    call.mockClear()
    chatInputStore.setState({ input: "" })
  })

  it("asks once when typing starts, not when the panel opens", () => {
    render(<DraftModelWarmup />)
    expect(call).not.toHaveBeenCalled()
    type("H")
    type("Hello")
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith(
      "models.warmup",
      expect.objectContaining({ model: "llama3", reason: "draft" })
    )
  })
})
