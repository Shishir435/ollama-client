import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WebSearchProviderConfig } from "@/lib/tools/web-search"
import WebSearchSetupDialog from "../web-search-setup-dialog"

const mocks = vi.hoisted(() => ({
  config: {} as WebSearchProviderConfig,
  updateConfig: vi.fn(),
  setActive: vi.fn(),
  setHint: vi.fn(),
  test: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [null, mocks.setHint]
}))
vi.mock("../../lib/test-web-search", () => ({ testWebSearch: mocks.test }))
vi.mock("../../stores/web-search-config-store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWebSearchConfig: () => ({
    config: mocks.config,
    updateConfig: mocks.updateConfig
  })
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  useChatContextSwitch: () => [false, mocks.setActive]
}))

const keyField = () =>
  screen.getByLabelText("settings.web_search.api_key.label")
const check = () =>
  screen.getByRole("button", { name: "chat.web_search_setup.check" })

describe("WebSearchSetupDialog", () => {
  const onClose = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.config = { provider: "bing", enabled: true }
  })

  it("saves the key and turns search on once a search worked", async () => {
    mocks.test.mockResolvedValue({ ok: true, count: 5 })
    render(<WebSearchSetupDialog onClose={onClose} />)
    expect(check()).toBeDisabled()

    fireEvent.change(keyField(), { target: { value: " tvly-1 " } })
    fireEvent.click(check())

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(mocks.test.mock.calls[0]?.[0]).toMatchObject({
      provider: "tavily",
      apiKey: "tvly-1"
    })
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith({
      provider: "tavily",
      apiKey: "tvly-1",
      apiKeysByProvider: { bing: "" },
      enabled: true
    })
    expect(mocks.setActive).toHaveBeenCalledWith(true)
    expect(mocks.setHint).toHaveBeenCalledWith(null)
  })

  it.each([
    ["native", "client"],
    ["auto", undefined]
  ] as const)(
    "lets the provider run where the source was %s",
    async (source, saved) => {
      mocks.config = {
        provider: "bing",
        enabled: false,
        executionSource: source
      }
      mocks.test.mockResolvedValue({ ok: true, count: 5 })
      render(<WebSearchSetupDialog onClose={onClose} />)
      fireEvent.change(keyField(), { target: { value: "tvly-1" } })
      fireEvent.click(check())

      await waitFor(() => expect(mocks.updateConfig).toHaveBeenCalledOnce())
      expect(mocks.updateConfig.mock.calls[0]?.[0].executionSource).toBe(saved)
    }
  )

  it("keeps the old settings and says why when the key does not work", async () => {
    mocks.test.mockResolvedValue({ ok: false, key: "auth failed" })
    render(<WebSearchSetupDialog onClose={onClose} />)
    fireEvent.change(keyField(), { target: { value: "wrong" } })
    fireEvent.click(check())

    expect(await screen.findByRole("alert")).toHaveTextContent("auth failed")
    expect(mocks.updateConfig).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.change(keyField(), { target: { value: "other" } })
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("drops a check that finishes after the key was edited", async () => {
    let finish: (result: { ok: true; count: number }) => void = () => {}
    mocks.test.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render(<WebSearchSetupDialog onClose={onClose} />)
    fireEvent.change(keyField(), { target: { value: "first" } })
    fireEvent.click(check())
    fireEvent.change(keyField(), { target: { value: "second" } })
    finish({ ok: true, count: 1 })

    await waitFor(() => expect(check()).toBeEnabled())
    expect(mocks.updateConfig).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("offers the saved key of the provider it switches to", async () => {
    mocks.config = {
      provider: "tavily",
      apiKey: "used-up",
      apiKeysByProvider: { ollama: "saved" },
      enabled: true
    }
    mocks.test.mockResolvedValue({ ok: true, count: 1 })
    render(<WebSearchSetupDialog onClose={onClose} />)
    expect(
      screen.getByText("chat.web_search_setup.saved_key")
    ).toBeInTheDocument()
    fireEvent.click(check())

    await waitFor(() =>
      expect(mocks.updateConfig).toHaveBeenCalledWith({
        provider: "ollama",
        apiKey: "saved",
        apiKeysByProvider: { ollama: "saved", tavily: "used-up" },
        enabled: true
      })
    )
  })
})
