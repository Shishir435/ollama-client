import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { TIMEOUT_FIELDS } from "@/features/model/components/content-extraction-constants"
import { TimeoutInputField } from "@/features/model/components/content-extraction-fields"

describe("content extraction fields", () => {
  it("commits a timeout only on blur and refuses out-of-range values", () => {
    const onValueChange = vi.fn()
    const field = TIMEOUT_FIELDS[0]

    render(
      <TimeoutInputField
        field={field}
        value={field.min}
        onValueChange={onValueChange}
        label="Timeout"
      />
    )
    const input = screen.getByRole("spinbutton", { name: "Timeout" })

    fireEvent.change(input, { target: { value: String(field.max + 1) } })
    expect(onValueChange).not.toHaveBeenCalled()
    fireEvent.blur(input)
    expect(onValueChange).not.toHaveBeenCalled()
    expect(screen.getByRole("alert")).toBeInTheDocument()

    fireEvent.change(input, { target: { value: String(field.max) } })
    fireEvent.blur(input)
    expect(onValueChange).toHaveBeenCalledWith(field.max)
  })
})
