import { fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { SettingsCard } from "../settings-card"
import {
  SettingsDisclosureProvider,
  SettingsDisclosureScope,
  SettingsLevelGate
} from "../settings-disclosure"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values?.count === undefined ? key : `${key}:${values.count}`
  })
}))

const renderFolded = (children: ReactNode, revealAll = false) =>
  render(
    <SettingsDisclosureProvider revealAll={revealAll}>
      {children}
    </SettingsDisclosureProvider>
  )

describe("settings disclosure", () => {
  it("folds a card's less-used controls behind a link inside that card", () => {
    renderFolded(
      <SettingsDisclosureScope>
        <SettingsLevelGate settingId="language-select">
          <span>basic content</span>
        </SettingsLevelGate>
        <SettingsLevelGate settingId="temperature">
          <span>advanced content</span>
        </SettingsLevelGate>
      </SettingsDisclosureScope>
    )

    expect(screen.getByText("basic content")).toBeInTheDocument()
    expect(screen.queryByText("advanced content")).toBeNull()

    const more = screen.getByRole("button", {
      name: "settings.disclosure.more_options"
    })
    expect(more).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(more)
    expect(screen.getByText("advanced content")).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: "settings.disclosure.fewer_options" })
    )
    expect(screen.queryByText("advanced content")).toBeNull()
  })

  it("folds a whole card to its header in place, and opens it in full", () => {
    renderFolded(
      <>
        <SettingsLevelGate>
          <SettingsCard title="Chunking" description="How files are split">
            <span>chunk size row</span>
            <SettingsLevelGate>
              <span>nested advanced row</span>
            </SettingsLevelGate>
          </SettingsCard>
        </SettingsLevelGate>
        <SettingsCard title="Memory" description="Remember chats">
          <span>memory row</span>
        </SettingsCard>
      </>
    )

    const header = screen.getByRole("button", { name: "Chunking" })
    expect(header).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByText("How files are split")).toBeNull()
    expect(screen.queryByText("chunk size row")).toBeNull()
    expect(screen.getByText("memory row")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Memory" })).toBeNull()

    fireEvent.click(header)

    expect(header).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("How files are split")).toBeInTheDocument()
    expect(screen.getByText("chunk size row")).toBeInTheDocument()
    /** The user already asked for this card: it does not fold again inside. */
    expect(screen.getByText("nested advanced row")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "settings.disclosure.more_options" })
    ).toBeNull()
  })

  it("shows everything, with no links, when the user or a deep link asks", () => {
    renderFolded(
      <SettingsDisclosureScope>
        <SettingsLevelGate settingId="temperature">
          <span>advanced content</span>
        </SettingsLevelGate>
      </SettingsDisclosureScope>,
      true
    )

    expect(screen.getByText("advanced content")).toBeInTheDocument()
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("never hides a gated control outside a folding scope", () => {
    render(
      <SettingsLevelGate settingId="temperature">
        <span>side panel control</span>
      </SettingsLevelGate>
    )
    expect(screen.getByText("side panel control")).toBeInTheDocument()
  })
})
