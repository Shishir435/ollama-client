import { Replace } from "lucide-react"
import { describe, expect, it } from "vitest"
import {
  SELECTION_ACTION_COMMANDS,
  selectionActionOptionLabel
} from "../action-commands"

describe("selection action icons", () => {
  it("gives every action its own icon, distinct from Replace", () => {
    const icons = Object.values(SELECTION_ACTION_COMMANDS).map(
      (command) => command.icon
    )

    expect(new Set(icons).size).toBe(icons.length)
    expect(icons).not.toContain(Replace)
  })
})

describe("selectionActionOptionLabel", () => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options?.language ? `${key}:${options.language}` : key

  it("names the language for Translate only", () => {
    expect(selectionActionOptionLabel(t, "translate-english", "Japanese")).toBe(
      "selection_button.actions.translate-english.tooltip:Japanese"
    )
    expect(selectionActionOptionLabel(t, "summarize", "Japanese")).toBe(
      "selection_button.actions.summarize.label"
    )
    expect(selectionActionOptionLabel(t, "translate-english")).toBe(
      "selection_button.actions.translate-english.label"
    )
  })
})
