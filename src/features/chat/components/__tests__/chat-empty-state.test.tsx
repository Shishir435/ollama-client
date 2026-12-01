import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { ChatEmptyState } from "../chat-empty-state"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/features/model/components/provider-settings", () => ({
  ProviderSettings: () => null
}))
const selectionConfig = vi.hoisted(() => ({
  value: { selectionActionsEnabled: false, showSelectionButton: false },
  set: vi.fn()
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [
    selectionConfig.value,
    selectionConfig.set,
    { isLoading: false }
  ]
}))
vi.mock("@/lib/browser-api", () => ({ openExternalUrl: vi.fn() }))

const providerModels = vi.hoisted(() => ({
  value: { status: "ready", refresh: vi.fn(), ollamaEnabled: true } as Record<
    string,
    unknown
  >
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => providerModels.value
}))

describe("ChatEmptyState", () => {
  beforeEach(() => {
    providerModels.value = {
      status: "ready",
      refresh: vi.fn(),
      ollamaEnabled: true
    }
  })

  it("names the product and shows no status once a provider answers", () => {
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.getByRole("heading", { name: "welcome.title" })).toBeTruthy()
    expect(screen.getByText("welcome.subtitle")).toBeTruthy()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("offers the selection toolbar as an opt-in switch", () => {
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    const toggle = screen.getByRole("switch", {
      name: "welcome.selection_actions"
    })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    const update = selectionConfig.set.mock.calls[0][0]
    expect(update({ minChars: 3 })).toMatchObject({
      selectionActionsEnabled: true,
      showSelectionButton: true
    })
  })

  it("says nothing while connecting", () => {
    providerModels.value = { ...providerModels.value, status: "loading" }
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("keeps the blocker through a background poll", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    const { rerender } = render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    providerModels.value = { ...providerModels.value, status: "loading" }
    rerender(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.getByRole("status")).toBeTruthy()
  })

  it("shows the blocker with retry, setup and the guide when no provider answers", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.getByRole("status")).toBeTruthy()
    expect(screen.getByText("onboarding.provider.recheck")).toBeTruthy()
    expect(screen.getByText("onboarding.provider.open_setup")).toBeTruthy()
    expect(screen.getByText(/welcome.setup_guide.full_guide_link/)).toBeTruthy()
  })

  it("offers prompt chips that fill the composer without sending", () => {
    chatInputStore.getState().setInput("")
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
    expect(chatInputStore.getState().input).toBe(
      "welcome.prompts.summarize.text"
    )
    expect(screen.getByText("welcome.prompts.hint")).toBeTruthy()
  })

  it("opens the file picker while preserving the user's question", () => {
    const openPicker = vi.fn()
    chatInputStore.getState().setInput("Compare these two invoices")
    render(<ChatEmptyState onAskAboutFile={openPicker} />)
    fireEvent.click(screen.getByText("welcome.prompts.file.label"))
    expect(openPicker).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().input).toBe("Compare these two invoices")
  })

  it("offers no prompt chips while a provider is blocking", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.queryByText("welcome.prompts.summarize.label")).toBeNull()
  })
})
