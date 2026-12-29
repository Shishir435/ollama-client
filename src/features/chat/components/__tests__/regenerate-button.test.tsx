import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { RegenerateButton } from "../regenerate-button"

const { menu } = vi.hoisted(() => ({ menu: vi.fn() }))
vi.mock("@/features/model/components/model-menu", () => ({
  ModelMenu: (props: { openOnMount?: boolean }) => {
    menu(props)
    return <div>menu</div>
  }
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

describe("RegenerateButton", () => {
  it("mounts the model menu, already open, on the first click", () => {
    render(<RegenerateButton model="m" onSelectModel={vi.fn()} />)
    expect(menu).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole("button", { name: "chat.actions.regenerate_with_model" })
    )
    expect(screen.getByText("menu")).toBeInTheDocument()
    expect(menu.mock.calls[0][0]).toMatchObject({ openOnMount: true })
  })
})
