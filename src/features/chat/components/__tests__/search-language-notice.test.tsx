import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import SearchLanguageNotice from "../search-language-notice"

const mocks = vi.hoisted(() => ({
  hint: null as { language: string | null } | null,
  setHint: vi.fn(),
  openOptionsInTab: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { language?: string }) =>
      values?.language ? `${key}:${values.language}` : key,
    i18n: { language: "en" }
  })
}))
vi.mock("@/lib/browser-api", () => ({
  openOptionsInTab: mocks.openOptionsInTab,
  runtime: { getURL: (path: string) => `chrome-extension://test/${path}` }
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [mocks.hint, mocks.setHint]
}))

describe("SearchLanguageNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.hint = { language: "hi" }
  })

  it.each([[null], [{ language: null }]])("shows nothing for %o", (hint) => {
    mocks.hint = hint
    const { container } = render(<SearchLanguageNotice />)
    expect(container).toBeEmptyDOMElement()
  })

  it("names the language and opens the model setting, once", () => {
    render(<SearchLanguageNotice />)
    expect(
      screen.getByText("chat.search_language.title:Hindi")
    ).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "chat.search_language.action" })
    )
    expect(mocks.openOptionsInTab).toHaveBeenCalledExactlyOnceWith(
      "chrome-extension://test/options.html?tab=knowledge&focus=embeddings-model-select"
    )
    expect(mocks.setHint).toHaveBeenCalledExactlyOnceWith({ language: null })
  })

  it("never comes back once dismissed", () => {
    render(<SearchLanguageNotice />)
    fireEvent.click(
      screen.getByRole("button", { name: "chat.search_language.dismiss" })
    )
    expect(mocks.setHint).toHaveBeenCalledExactlyOnceWith({ language: null })
    expect(mocks.openOptionsInTab).not.toHaveBeenCalled()
  })
})
