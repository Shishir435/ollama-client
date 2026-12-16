import { fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { StagedAttachmentChips } from "../staged-attachment-chips"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string }) =>
      values?.name ? `${key.split(".").pop()} ${values.name}` : key
  })
}))

const named = (name: string) => new File(["x"], name, { type: "text/plain" })
const noop = () => undefined

describe("StagedAttachmentChips", () => {
  it("renders nothing when nothing is staged", () => {
    const { container } = render(
      <StagedAttachmentChips
        states={[]}
        onRemoveFile={noop}
        onRetryFile={noop}
        onRemoveImage={noop}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it("shows processing, ready and failed files, each removable by name, with Retry only on the failure", () => {
    const working = named("working.pdf")
    const ready = named("ready.txt")
    const failed = named("broken.docx")
    const states: FileProcessingState[] = [
      { file: working, status: "processing" },
      { file: ready, status: "success" },
      { file: failed, status: "error", error: "Could not read this file" }
    ]
    const onRemoveFile = vi.fn()
    const onRetryFile = vi.fn()
    render(
      <StagedAttachmentChips
        states={states}
        onRemoveFile={onRemoveFile}
        onRetryFile={onRetryFile}
        onRemoveImage={noop}
      />
    )

    const items = screen.getAllByRole("listitem")
    expect(items.map((item) => item.dataset.status)).toEqual([
      "processing",
      "success",
      "error"
    ])
    expect(items[0].querySelector(".animate-spin")).not.toBeNull()
    expect(items[2]).toHaveAttribute("title", "Could not read this file")
    expect(
      screen.getAllByRole("button", { name: /^retry_named/ })
    ).toHaveLength(1)

    fireEvent.click(
      within(items[2]).getByRole("button", {
        name: "retry_named broken.docx"
      })
    )
    expect(onRetryFile).toHaveBeenCalledWith(failed)
    fireEvent.click(
      within(items[1]).getByRole("button", {
        name: "remove_named ready.txt"
      })
    )
    expect(onRemoveFile).toHaveBeenCalledWith(ready)
  })

  it("shows ready images as removable chips", () => {
    const onRemoveImage = vi.fn()
    render(
      <StagedAttachmentChips
        states={[]}
        images={[
          {
            imageId: "img-1",
            fileName: "shot.png",
            mimeType: "image/png",
            size: 4,
            base64: "AAAA"
          }
        ]}
        onRemoveFile={noop}
        onRetryFile={noop}
        onRemoveImage={onRemoveImage}
      />
    )
    expect(screen.getByText("shot.png")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "remove shot.png" }))
    expect(onRemoveImage).toHaveBeenCalledWith("img-1")
  })

  it("renders the same file staged twice without duplicate keys", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const file = named("same.txt")
    render(
      <StagedAttachmentChips
        states={[
          { file, status: "success" },
          { file, status: "success" }
        ]}
        onRemoveFile={noop}
        onRetryFile={noop}
        onRemoveImage={noop}
      />
    )
    expect(screen.getAllByRole("listitem")).toHaveLength(2)
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})
