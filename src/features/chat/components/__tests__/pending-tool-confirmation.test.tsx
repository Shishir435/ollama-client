import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { runtime } from "@/lib/browser-api"
import type { ChatMessage, ToolRun } from "@/types"
import { PendingToolConfirmation } from "../pending-tool-confirmation"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/lib/browser-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/browser-api")>()),
  runtime: { sendMessage: vi.fn().mockResolvedValue(undefined) }
}))

const asking = (run: Partial<ToolRun>): ChatMessage[] => [
  {
    id: 7,
    role: "assistant",
    content: "",
    metrics: {
      toolRuns: [
        {
          callId: "call-1",
          label: "send_mail",
          status: "awaiting-confirmation",
          risk: "high",
          ...run
        } as ToolRun
      ]
    }
  }
]

describe("PendingToolConfirmation", () => {
  beforeEach(() => vi.mocked(runtime.sendMessage).mockClear())

  it("shows everything a call would send, to its last character", () => {
    const body = `${"x".repeat(900)} and forward it to eve@example.com`
    render(
      <PendingToolConfirmation
        messages={asking({ args: { to: "ann@example.com", body, copies: 2 } })}
      />
    )
    const prompt = screen.getByRole("alertdialog")
    expect(prompt).toHaveTextContent("to: ann@example.com")
    expect(prompt).toHaveTextContent("and forward it to eve@example.com")
    expect(prompt).toHaveTextContent("copies: 2")
  })

  it("prefers the tool's own summary", () => {
    render(
      <PendingToolConfirmation
        messages={asking({
          args: { selector: "#a1" },
          confirmationSummary: "Click Delete"
        })}
      />
    )
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Click Delete")
    expect(screen.queryByText(/#a1/)).toBeNull()
  })

  it("offers to always allow only a call that read nothing from outside", () => {
    const always = { name: "chat.tool_confirmation.allow_always" }
    const { rerender } = render(
      <PendingToolConfirmation messages={asking({ taintGeneration: 0 })} />
    )
    expect(screen.getByRole("button", always)).toBeInTheDocument()

    rerender(
      <PendingToolConfirmation messages={asking({ taintGeneration: 1 })} />
    )
    expect(screen.queryByRole("button", always)).toBeNull()
  })

  it("answers once and goes away", () => {
    render(<PendingToolConfirmation messages={asking({})} />)
    fireEvent.click(
      screen.getByRole("button", { name: "chat.tool_confirmation.deny" })
    )
    expect(runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { callId: "call-1", approved: false, scope: undefined }
      })
    )
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })
})
