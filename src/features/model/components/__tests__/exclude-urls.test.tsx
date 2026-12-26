import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { DEFAULT_EXCLUDE_URLS } from "@/lib/constants"
import { ExcludedUrls } from "../exclude-urls"

vi.mock("react-i18next", () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
  useTranslation: () => ({
    t: (key: string, values?: { pattern?: string }) =>
      values?.pattern ? `${key} ${values.pattern}` : key
  })
}))

const setup = (patterns: string[] = []) => {
  const onAdd = vi.fn()
  const onRemove = vi.fn()
  render(<ExcludedUrls patterns={patterns} onAdd={onAdd} onRemove={onRemove} />)
  const input = screen.getByRole("textbox")
  const type = (value: string) => {
    fireEvent.change(input, { target: { value } })
    return fireEvent.keyDown(input, { key: "Enter" })
  }
  return { onAdd, onRemove, input, type }
}

describe("ExcludedUrls", () => {
  it("adds the typed pattern on Enter, without submitting a form around it", () => {
    const { onAdd, input, type } = setup()
    expect(type("  bank.com ")).toBe(false)
    expect(onAdd).toHaveBeenCalledExactlyOnceWith("bank.com")
    expect(input).toHaveValue("")
  })

  it("adds nothing while another key is pressed", () => {
    const { onAdd, input } = setup()
    fireEvent.change(input, { target: { value: "bank.com" } })
    fireEvent.keyDown(input, { key: "a" })
    expect(onAdd).not.toHaveBeenCalled()
  })

  it("explains why a pattern was refused, until the text changes", () => {
    const { onAdd, input, type } = setup(["bank.com"])
    type("bank.com")
    expect(onAdd).not.toHaveBeenCalled()
    expect(screen.getByRole("alert")).toHaveTextContent(
      "model.exclude_urls.pattern_exists_error"
    )
    fireEvent.change(input, { target: { value: "bank.co" } })
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("removes an added pattern, but offers no button for a built-in one", () => {
    const { onRemove } = setup([DEFAULT_EXCLUDE_URLS[0], "bank.com"])
    const remove = screen.getAllByRole("button", {
      name: /model.exclude_urls.remove_pattern/
    })
    expect(remove).toHaveLength(1)
    fireEvent.click(remove[0])
    expect(onRemove).toHaveBeenCalledExactlyOnceWith("bank.com")
  })
})
