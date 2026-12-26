import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { ChatMessageFooter } from "@/features/chat/components/chat-message-footer"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "chat.actions.delete": "Delete Message",
        "chat.actions.export": "Export",
        "chat.actions.more": "More",
        "chat.actions.switch_model_tooltip": "Switch model"
      })[key] ?? key
  })
}))

vi.mock("@/features/chat/components/copy-button", () => ({
  CopyButton: () => <button type="button">Copy</button>
}))

vi.mock("@/features/chat/components/speech-button", () => ({
  SpeechButton: () => <button type="button">Speak</button>
}))

vi.mock("@/features/chat/components/regenerate-button", () => ({
  RegenerateButton: () => <button type="button">Regenerate</button>
}))

describe("ChatMessageFooter", () => {
  it("renders connected actions and compact model chip", () => {
    render(
      <ChatMessageFooter
        msg={{
          role: "assistant",
          content: "answer",
          model: "deepseek-r1:8b",
          timestamp: 1
        }}
        isUser={false}
        onExport={vi.fn()}
        onDelete={vi.fn()}
        onRegenerate={vi.fn()}
      />
    )

    // Export + delete now collapse into a single "..." overflow trigger
    // (closed by default), so neither is rendered inline.
    expect(screen.getByRole("button", { name: /More/i })).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /Delete Message/i })
    ).not.toBeInTheDocument()
    expect(screen.getByText("deepseek-r1:8b")).toBeInTheDocument()
  })

  it("leaves error reporting to the error panel instead of duplicating it", () => {
    render(
      <ChatMessageFooter
        msg={{
          role: "assistant",
          content: "Provider failed",
          error: { kind: "provider", status: 500 },
          timestamp: 1
        }}
        isUser={false}
      />
    )

    // The footer used to build its own report URL with no diagnostics and no
    // local checks, two rows below the panel's richer one. One failed turn gets
    // one report entry point.
    expect(
      screen.queryByRole("link", { name: "chat.errors.report_issue" })
    ).not.toBeInTheDocument()
  })

  it("shows Edit on a user message without opening any menu", () => {
    const onEdit = vi.fn()
    render(
      <ChatMessageFooter
        msg={{ role: "user", content: "question", timestamp: 1 }}
        isUser
        onEdit={onEdit}
        onDelete={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "chat.actions.edit" }))
    expect(onEdit).toHaveBeenCalledOnce()
    expect(
      screen.queryByRole("button", { name: /Fork/i })
    ).not.toBeInTheDocument()
  })

  it("names the versions of an edited turn and moves between them", () => {
    const onNavigate = vi.fn()
    render(
      <ChatMessageFooter
        msg={{
          id: 2,
          role: "user",
          content: "question",
          timestamp: 1,
          siblingIds: [1, 2, 3]
        }}
        isUser
        onNavigate={onNavigate}
      />
    )

    expect(
      screen.getByRole("group", { name: "chat.actions.version_position" })
    ).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "chat.actions.next_version" })
    )
    expect(onNavigate).toHaveBeenCalledWith(3)
    fireEvent.click(
      screen.getByRole("button", { name: "chat.actions.previous_version" })
    )
    expect(onNavigate).toHaveBeenCalledWith(1)
  })

  it("names every action, with the export formats in a second menu", async () => {
    const onExport = vi.fn()
    render(
      <ChatMessageFooter
        msg={{ role: "assistant", content: "answer", timestamp: 1, done: true }}
        isUser={false}
        onExport={onExport}
        onDelete={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: /More/i }))
    expect(
      await screen.findByRole("menuitem", { name: "Delete Message" })
    ).toHaveTextContent("common.actions.delete")
    expect(
      screen.queryByRole("menuitem", { name: "sessions.export.format_pdf" })
    ).toBeNull()

    fireEvent.click(screen.getByRole("menuitem", { name: "Export" }))
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "sessions.export.format_pdf"
      })
    )
    expect(onExport).toHaveBeenCalledWith("pdf")
  })
})
