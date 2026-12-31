import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import WebSearchProviderNotice from "../web-search-provider-notice"

const mocks = vi.hoisted(() => ({
  hint: null as { provider: string; answered: boolean } | null,
  setHint: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [mocks.hint, mocks.setHint]
}))
vi.mock("../../stores/web-search-config-store", () => ({
  useWebSearchConfig: () => ({ config: { provider: "bing" } })
}))
vi.mock("../web-search-setup-dialog", () => ({
  default: () => <p>setup dialog</p>
}))

describe("WebSearchProviderNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.hint = { provider: "bing", answered: false }
  })

  it.each([
    [null],
    [{ provider: "bing", answered: true }],
    [{ provider: "sogou", answered: false }]
  ])("shows nothing for %o", (hint) => {
    mocks.hint = hint
    const { container } = render(<WebSearchProviderNotice />)
    expect(container).toBeEmptyDOMElement()
  })

  it("opens the setup", async () => {
    render(<WebSearchProviderNotice />)
    fireEvent.click(
      screen.getByRole("button", { name: "chat.web_search_setup.change" })
    )
    expect(await screen.findByText("setup dialog")).toBeInTheDocument()
    expect(mocks.setHint).not.toHaveBeenCalled()
  })

  it("stays away for this provider once dismissed", () => {
    render(<WebSearchProviderNotice />)
    fireEvent.click(
      screen.getByRole("button", { name: "chat.search_language.dismiss" })
    )
    expect(mocks.setHint).toHaveBeenCalledExactlyOnceWith({
      provider: "bing",
      answered: true
    })
  })
})
