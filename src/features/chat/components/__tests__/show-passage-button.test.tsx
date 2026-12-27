import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ShowPassageButton } from "../show-passage-button"

const mocks = vi.hoisted(() => ({
  highlightPassage: vi.fn(),
  pagePassage: vi.fn(),
  seekPageVideo: vi.fn(async () => undefined),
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

vi.mock("../../lib/seek-video", () => ({
  VideoError: class extends Error {},
  seekPageVideo: mocks.seekPageVideo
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

  it("plays the video a caption is from instead of looking for its text", () => {
    mocks.pagePassage.mockReturnValue({ tabId: 7, title: "Talk", texts: ["x"] })
    render(
      <ShowPassageButton
        source={{ title: "Talk", content: "12:30 spoken words", fileId: "7" }}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "media.seek" }))
    expect(mocks.seekPageVideo).toHaveBeenCalledWith(
      { tabId: 7, title: "Talk" },
      750
    )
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
