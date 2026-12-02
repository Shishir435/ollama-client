import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { CommittedNumberField } from "../committed-number-field"

const setup = (onCommit = vi.fn()) => {
  render(
    <CommittedNumberField
      id="n"
      value={5000}
      min={2000}
      max={9000}
      onCommit={onCommit}
    />
  )
  return { onCommit, input: screen.getByRole("spinbutton") }
}

describe("CommittedNumberField", () => {
  it("lets a number be typed digit by digit and commits on Enter", () => {
    const { onCommit, input } = setup()
    fireEvent.change(input, { target: { value: "8" } })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: "8000" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onCommit).toHaveBeenCalledWith(8000)
  })

  it.each(["", "8", "20000", "2500.5"])(
    "refuses %j with an inline error and stores nothing",
    (text) => {
      const { onCommit, input } = setup()
      fireEvent.change(input, { target: { value: text } })
      fireEvent.blur(input)
      expect(onCommit).not.toHaveBeenCalled()
      expect(screen.getByRole("alert")).toHaveTextContent(
        "settings.number_field.out_of_range"
      )
    }
  )
})
