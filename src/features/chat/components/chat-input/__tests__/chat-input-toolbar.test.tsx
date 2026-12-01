import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { ChatInputToolbar } from "../chat-input-toolbar"

vi.mock("@/features/model/components/model-menu", () => ({
  ModelMenu: () => <span>model</span>
}))
vi.mock("@/features/model/components/reasoning-effort-menu", () => ({
  ReasoningEffortMenu: () => null
}))
vi.mock("@/features/model/hooks/use-connection-health", () => ({
  useConnectionHealth: () => undefined
}))
vi.mock("../context-settings-menu", () => ({
  ContextSettingsMenu: () => <span>context</span>
}))
vi.mock("../destination-indicator", () => ({
  DestinationIndicator: () => null
}))
vi.mock("../voice-input-button", () => ({
  VoiceInputButton: ({ disabled }: { disabled?: boolean }) => (
    <button type="button" disabled={disabled}>
      dictate
    </button>
  )
}))

describe("ChatInputToolbar", () => {
  it("puts attach and dictate in the row, and hands picked files to the composer", () => {
    const onFilesSelected = vi.fn()
    const { container } = render(
      <ChatInputToolbar
        isLoading={false}
        onFilesSelected={onFilesSelected}
        acceptImages
      />
    )

    expect(screen.getByRole("button", { name: "dictate" })).toBeEnabled()
    expect(
      screen.getByRole("button", {
        name: "file_upload.button.aria_label_with_images"
      })
    ).toBeEnabled()

    const picked = new File(["x"], "notes.txt", { type: "text/plain" })
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input?.accept).toContain("image/")
    fireEvent.change(input as HTMLInputElement, { target: { files: [picked] } })
    expect(onFilesSelected).toHaveBeenCalledTimes(1)
  })

  it("holds both while a reply is generating", () => {
    render(
      <ChatInputToolbar
        isLoading
        onFilesSelected={vi.fn()}
        acceptImages={false}
      />
    )
    expect(screen.getByRole("button", { name: "dictate" })).toBeDisabled()
    expect(
      screen.getByRole("button", { name: "file_upload.button.aria_label" })
    ).toBeDisabled()
  })
})
