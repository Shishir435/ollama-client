import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ShowPassageButton } from "../show-passage-button"

const mocks = vi.hoisted(() => ({
  highlightPassage: vi.fn(),
  pagePassage: vi.fn(),
  toast: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast })
}))

vi.mock("../../lib/citation-passage", () => ({
  pagePassage: mocks.pagePassage,
  highlightPassage: mocks.highlightPassage
}))

const source = { title: "Page", content: "text" }

describe("ShowPassageButton", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.pagePassage.mockReturnValue({ title: "Page", texts: ["text"] })
  })

  const jump = async () => {
    render(<ShowPassageButton source={source} />)
    fireEvent.click(screen.getByRole("button", { name: "smart.jump" }))
  }

  it("renders nothing when the source has no passage", () => {
    mocks.pagePassage.mockReturnValue(undefined)
    const { container } = render(<ShowPassageButton source={source} />)
    expect(container).toBeEmptyDOMElement()
  })

  it("stays quiet when the passage was highlighted", async () => {
    mocks.highlightPassage.mockResolvedValue("ok")
    await jump()
    await waitFor(() => expect(mocks.highlightPassage).toHaveBeenCalled())
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it.each([
    ["closed", "smart.jumpClosed"],
    ["denied", "smart.jumpDenied"],
    ["notFound", "smart.jumpNotFound"]
  ])("maps %s to %s", async (result, title) => {
    mocks.highlightPassage.mockResolvedValue(result)
    await jump()
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title,
        variant: "destructive"
      })
    )
  })

  it("falls back to the generic message when highlighting throws", async () => {
    mocks.highlightPassage.mockRejectedValue(new Error("no tab"))
    await jump()
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: "smart.jumpError",
        variant: "destructive"
      })
    )
  })
})
