import { fireEvent, render, screen } from "@testing-library/react"
import type React from "react"
import { FormProvider, useForm, useWatch } from "react-hook-form"
import { describe, expect, it, vi } from "vitest"
import type { FormValues } from "@/features/model/lib/model-form-config"
import {
  ANSWER_STYLES,
  AnswerStyleCard,
  answerStyleFor
} from "../answer-style-card"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))

const Values = () => {
  const temperature = useWatch<FormValues>({ name: "temperature" })
  const topP = useWatch<FormValues>({ name: "top_p" })
  return <output>{`${temperature}/${topP}`}</output>
}

const Harness = ({
  temperature,
  top_p
}: Pick<FormValues, "temperature" | "top_p">) => {
  const methods = useForm<FormValues>({
    defaultValues: { temperature, top_p } as FormValues
  })
  return (
    <FormProvider {...methods}>
      <AnswerStyleCard />
      <Values />
    </FormProvider>
  ) as React.ReactElement
}

describe("AnswerStyleCard", () => {
  it("reads the stored default as Balanced and writes a style's numbers", () => {
    render(<Harness {...ANSWER_STYLES.balanced} />)
    const balanced = screen.getByRole("button", {
      name: "settings.model.answer_style.styles.balanced.label"
    })
    expect(balanced).toHaveAttribute("aria-pressed", "true")

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.model.answer_style.styles.precise.label"
      })
    )
    expect(document.querySelector("output")).toHaveTextContent(
      `${ANSWER_STYLES.precise.temperature}/${ANSWER_STYLES.precise.top_p}`
    )
    expect(
      screen.getByText("settings.model.answer_style.styles.precise.description")
    ).toBeInTheDocument()
  })

  it("names a hand-tuned mix as the user's own instead of a style", () => {
    render(<Harness temperature={0.55} top_p={0.9} />)
    expect(answerStyleFor(0.55, 0.9)).toBeNull()
    expect(
      screen.getByText(
        'settings.model.answer_style.custom:{"temperature":0.55,"topP":0.9}'
      )
    ).toBeInTheDocument()
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveAttribute("aria-pressed", "false")
    }
  })
})
