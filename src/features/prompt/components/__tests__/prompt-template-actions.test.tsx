import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { PromptTemplateActions } from "../prompt-template-actions"

const mocks = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast })
}))

describe("PromptTemplateActions", () => {
  it("names the overflow trigger", () => {
    render(
      <PromptTemplateActions
        onExport={vi.fn()}
        onImport={vi.fn()}
        onReset={vi.fn()}
      />
    )
    expect(
      screen.getByRole("button", { name: "settings.prompts.more_actions" })
    ).toBeInTheDocument()
  })

  it("reports an unreadable import file with a toast, not an alert", async () => {
    const alert = vi.fn()
    vi.stubGlobal("alert", alert)
    const onImport = vi.fn()
    const { container } = render(
      <PromptTemplateActions
        onExport={vi.fn()}
        onImport={onImport}
        onReset={vi.fn()}
      />
    )
    const input = container.querySelector("input[type=file]") as HTMLElement
    fireEvent.change(input, {
      target: { files: [new File(["not json"], "t.json")] }
    })
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        description: "settings.prompts.import_failed",
        variant: "destructive"
      })
    )
    expect(alert).not.toHaveBeenCalled()
    expect(onImport).not.toHaveBeenCalled()
  })
})
