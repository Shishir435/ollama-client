import { fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { PromptTemplate } from "@/types"
import { PromptTemplateForm } from "../prompt-template-form"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const stored: PromptTemplate = {
  id: "one",
  title: "Outline",
  userPrompt: "Write an outline"
}

/** Takes each save back as its stored values, as the real list does. */
const Editor = ({
  onEdit
}: {
  onEdit: (c: Partial<PromptTemplate>) => void
}) => {
  const [template, setTemplate] = useState(stored)
  return (
    <PromptTemplateForm
      initialValues={template}
      onEdit={(changes) => {
        onEdit(changes)
        setTemplate((current) => ({ ...current, ...changes }))
      }}
    />
  )
}

const field = (name: string) =>
  screen.getByLabelText<HTMLInputElement>(`settings.prompts.form.${name}`)
const type = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } })

describe("editing a stored template", () => {
  afterEach(() => vi.useRealTimers())

  it("keeps the space between words and saves the title once, when left", () => {
    const onEdit = vi.fn()
    render(<Editor onEdit={onEdit} />)
    for (const value of ["My", "My ", "My n", "My name "]) type("title", value)
    expect(field("title").value).toBe("My name ")
    expect(onEdit).not.toHaveBeenCalled()

    fireEvent.blur(field("title"))
    expect(onEdit.mock.calls).toEqual([[{ title: "My name" }]])
    expect(field("title").value).toBe("My name")
  })

  it("lets a prompt be cleared and rewritten without saving it empty", () => {
    const onEdit = vi.fn()
    render(<Editor onEdit={onEdit} />)
    type("user_prompt", "")
    fireEvent.blur(field("user_prompt"))
    expect(field("user_prompt").value).toBe("")
    expect(field("user_prompt").getAttribute("aria-invalid")).toBe("true")
    expect(onEdit).not.toHaveBeenCalled()

    type("user_prompt", "New prompt")
    fireEvent.blur(field("user_prompt"))
    expect(onEdit.mock.calls).toEqual([[{ userPrompt: "New prompt" }]])
  })

  it("saves a long prompt after a pause without touching what is typed", () => {
    vi.useFakeTimers()
    const onEdit = vi.fn()
    render(<Editor onEdit={onEdit} />)
    type("user_prompt", "Write two ")
    vi.advanceTimersByTime(1000)
    expect(onEdit.mock.calls).toEqual([[{ userPrompt: "Write two" }]])
    expect(field("user_prompt").value).toBe("Write two ")
  })
})
