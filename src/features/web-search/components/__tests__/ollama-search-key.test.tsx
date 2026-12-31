import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WebSearchProviderConfig } from "@/lib/tools/web-search"
import { OllamaSearchKey } from "../ollama-search-key"

const mocks = vi.hoisted(() => ({
  config: {} as WebSearchProviderConfig,
  updateConfig: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("../../stores/web-search-config-store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWebSearchConfig: () => mocks
}))

const field = () =>
  screen.getByLabelText("settings.providers.ollama_search_key.label")
const openWebSearch = () =>
  screen.queryByRole("button", { name: "settings.web_search.title" })

describe("OllamaSearchKey", () => {
  const onOpen = vi.fn()
  beforeEach(() => vi.clearAllMocks())

  it("saves the key without switching from another provider", () => {
    mocks.config = {
      provider: "tavily",
      apiKey: "tavily-key",
      apiKeysByProvider: { brave: "brave-key" },
      enabled: true
    }
    render(<OllamaSearchKey onOpenWebSearch={onOpen} />)
    expect(field()).toHaveValue("")
    fireEvent.change(field(), { target: { value: "ollama-key" } })
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith({
      apiKeysByProvider: { brave: "brave-key", ollama: "ollama-key" }
    })

    const button = openWebSearch()
    expect(button).toBeInTheDocument()
    if (button) fireEvent.click(button)
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it("shows the key search uses, and no hint once Ollama is chosen", () => {
    mocks.config = { provider: "ollama", apiKey: "saved", enabled: true }
    render(<OllamaSearchKey onOpenWebSearch={onOpen} />)
    expect(screen.getByText("settings.secret_key.saved")).toBeInTheDocument()
    expect(openWebSearch()).not.toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: "settings.secret_key.replace" })
    )
    fireEvent.change(field(), { target: { value: "new" } })
    expect(mocks.updateConfig).toHaveBeenLastCalledWith({ apiKey: "new" })
    fireEvent.click(
      screen.getByRole("button", { name: "settings.secret_key.cancel" })
    )
    expect(mocks.updateConfig).toHaveBeenLastCalledWith({ apiKey: "saved" })
  })
})
