import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AppearanceContext } from "@/hooks/use-appearance"
import { defaultAppearance } from "@/lib/storage/appearance"
import AppearanceTab from "../appearance-tab"

const mocks = vi.hoisted(() => ({ setTheme: vi.fn() }))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/stores/theme", () => ({
  useThemeStore: () => ({ theme: "dark", setTheme: mocks.setTheme })
}))

const renderTab = () => {
  const setValue = vi.fn()
  const context = [
    { ...defaultAppearance, fontSize: defaultAppearance.fontSize + 2 },
    setValue,
    { isLoading: false }
  ] as unknown as NonNullable<React.ContextType<typeof AppearanceContext>>
  render(
    <AppearanceContext.Provider value={context}>
      <AppearanceTab />
    </AppearanceContext.Provider>
  )
  return setValue
}

describe("AppearanceTab reset", () => {
  beforeEach(() => vi.clearAllMocks())

  it("asks before resetting and changes nothing until confirmed", async () => {
    const setValue = renderTab()

    fireEvent.click(
      screen.getByRole("button", { name: "settings.appearance.reset" })
    )

    const dialog = await screen.findByRole("alertdialog")
    expect(
      within(dialog).getByText("settings.appearance.reset_confirm")
    ).toBeInTheDocument()
    expect(setValue).not.toHaveBeenCalled()
    expect(mocks.setTheme).not.toHaveBeenCalled()

    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "settings.reset.module_dialog.confirm"
      })
    )

    expect(setValue).toHaveBeenCalledWith(defaultAppearance)
    expect(mocks.setTheme).toHaveBeenCalledWith("system")
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
  })

  it("keeps the current appearance when the reset is cancelled", async () => {
    const setValue = renderTab()

    fireEvent.click(
      screen.getByRole("button", { name: "settings.appearance.reset" })
    )
    const dialog = await screen.findByRole("alertdialog")
    fireEvent.click(
      within(dialog).getByRole("button", { name: "common.cancel" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(setValue).not.toHaveBeenCalled()
    expect(mocks.setTheme).not.toHaveBeenCalled()
  })
})
