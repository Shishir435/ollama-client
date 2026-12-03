import { fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import {
  SettingsDisclosureControl,
  SettingsDisclosureProvider,
  SettingsLevelGate
} from "../settings-disclosure"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values?.count === undefined ? key : `${key}:${values.count}`
  })
}))

describe("settings disclosure", () => {
  it("shows only settings available at the current level", () => {
    render(
      <SettingsDisclosureProvider level="power">
        <SettingsLevelGate level="basic">
          <span>basic content</span>
        </SettingsLevelGate>
        <SettingsLevelGate settingId="voice-selection">
          <span>power content</span>
        </SettingsLevelGate>
        <SettingsLevelGate settingId="temperature">
          <span>advanced content</span>
        </SettingsLevelGate>
      </SettingsDisclosureProvider>
    )

    expect(screen.getByText("basic content")).toBeInTheDocument()
    expect(screen.getByText("power content")).toBeInTheDocument()
    expect(screen.queryByText("advanced content")).toBeNull()
  })

  it("shows everything when the switch is turned on", () => {
    const onLevelChange = vi.fn()

    const Harness = () => {
      const [level, setLevel] = useState<"basic" | "power" | "advanced">(
        "basic"
      )
      return (
        <SettingsDisclosureProvider level={level}>
          <SettingsDisclosureControl
            tab="general"
            level={level}
            onLevelChange={(next) => {
              onLevelChange(next)
              setLevel(next)
            }}
          />
          <SettingsLevelGate level="advanced">
            <span>advanced content</span>
          </SettingsLevelGate>
        </SettingsDisclosureProvider>
      )
    }

    render(<Harness />)

    const toggle = screen.getByRole("switch", {
      name: "settings.disclosure.switch_label"
    })
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(/settings.disclosure.switch_hidden:/)).toBeVisible()
    expect(screen.queryByText("advanced content")).toBeNull()

    fireEvent.click(toggle)

    expect(onLevelChange).toHaveBeenCalledWith("advanced")
    expect(toggle).toBeChecked()
    expect(screen.getByText("advanced content")).toBeInTheDocument()
    expect(
      screen.getByText("settings.disclosure.switch_all_shown")
    ).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(onLevelChange).toHaveBeenLastCalledWith("basic")
  })

  it("counts from what a search hit revealed while keeping the switch off", () => {
    render(
      <SettingsDisclosureControl
        tab="general"
        level="basic"
        shownLevel="advanced"
        onLevelChange={vi.fn()}
      />
    )
    expect(screen.queryByText(/settings.disclosure.switch_hidden/)).toBeNull()
    expect(
      screen.getByRole("switch", { name: "settings.disclosure.switch_label" })
    ).not.toBeChecked()
  })
})
