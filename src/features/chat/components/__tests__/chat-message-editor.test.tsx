import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { ChatMessageEditor } from "@/features/chat/components/chat-message-editor"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

describe("ChatMessageEditor", () => {
  it("saves on Enter", () => {
    const onSave = vi.fn()
    render(
      <ChatMessageEditor
        initialContent="hello"
        onSave={onSave}
        onCancel={vi.fn()}
      />
    )
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" })
    expect(onSave).toHaveBeenCalledWith("hello")
  })

  it("does not save on the Enter that commits an IME candidate", () => {
    const onSave = vi.fn()
    render(
      <ChatMessageEditor
        initialContent="hello"
        onSave={onSave}
        onCancel={vi.fn()}
      />
    )
    const field = screen.getByRole("textbox")
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 })
    fireEvent.keyDown(field, { key: "Enter", isComposing: true })
    expect(onSave).not.toHaveBeenCalled()
  })

  it("keeps a second way out that hands the text over without the primary action", () => {
    const onSave = vi.fn()
    const onSecondary = vi.fn()
    render(
      <ChatMessageEditor
        initialContent="hello"
        onSave={onSave}
        onSecondary={onSecondary}
        secondaryLabel="Save without resending"
        submitLabel="Send"
        onCancel={vi.fn()}
      />
    )
    fireEvent.click(
      screen.getByRole("button", { name: "Save without resending" })
    )
    expect(onSecondary).toHaveBeenCalledWith("hello")
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    expect(onSave).toHaveBeenCalledWith("hello")
  })
})
