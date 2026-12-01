import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useConnectorAddStore } from "../../stores/connector-add-store"
import { ConnectorsSettings } from "../connectors-settings"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock("../../hooks/use-connectors", () => ({
  useConnectors: () => ({
    connectors: [],
    loading: false,
    busy: new Set<string>(),
    save: vi.fn(),
    refresh: vi.fn(),
    remove: vi.fn(),
    setTool: vi.fn(),
    connectBridge: vi.fn()
  })
}))

describe("ConnectorsSettings add flow", () => {
  beforeEach(() => {
    act(() =>
      useConnectorAddStore.setState({
        mode: "popular",
        othersOpen: false,
        planEntries: []
      })
    )
  })

  it("leads with popular and Server URL, tucking the rest under one disclosure", () => {
    render(<ConnectorsSettings />)
    expect(
      screen.getByRole("tab", { name: "settings.connectors.modes.popular" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("tab", { name: "settings.connectors.modes.manual" })
    ).toBeInTheDocument()
    for (const mode of ["import", "registry", "bridge"]) {
      expect(
        screen.queryByRole("tab", {
          name: `settings.connectors.modes.${mode}`
        })
      ).toBeNull()
    }

    fireEvent.click(
      screen.getByRole("button", { name: "settings.connectors.other_ways" })
    )
    for (const mode of ["import", "registry", "bridge"]) {
      expect(
        screen.getByRole("tab", { name: `settings.connectors.modes.${mode}` })
      ).toBeInTheDocument()
    }
  })

  it("keeps the chosen mode when the tab is left and reopened", () => {
    const first = render(<ConnectorsSettings />)
    fireEvent.click(
      screen.getByRole("tab", { name: "settings.connectors.modes.manual" })
    )
    first.unmount()

    render(<ConnectorsSettings />)
    expect(
      screen.getByRole("tab", { name: "settings.connectors.modes.manual" })
    ).toHaveAttribute("aria-selected", "true")
  })
})
