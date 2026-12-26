import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { RatingRequestCard } from "../rating-request-card"

const state = vi.hoisted(() => ({
  request: { answers: 10, closed: false },
  open: vi.fn()
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [
    state.request,
    (update: (current: typeof state.request) => typeof state.request) => {
      state.request = update(state.request)
    }
  ]
}))
vi.mock("@/lib/browser-api", () => ({ openExternalUrl: state.open }))
vi.mock("@/lib/rating-request", () => ({
  ANSWERS_BEFORE_RATING_REQUEST: 10,
  reviewUrl: () => "https://store.example/reviews"
}))

describe("RatingRequestCard", () => {
  beforeEach(() => {
    state.request = { answers: 10, closed: false }
    state.open.mockClear()
  })

  it("stays away until there are enough answers", () => {
    state.request = { answers: 9, closed: false }
    const { container } = render(<RatingRequestCard />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ["rating.dismiss", 0],
    ["rating.review", 1]
  ])("never asks again after %s", (name, opened) => {
    const { container, rerender } = render(<RatingRequestCard />)
    fireEvent.click(screen.getByRole("button", { name }))
    expect(state.open).toHaveBeenCalledTimes(opened)
    expect(state.request).toEqual({ answers: 10, closed: true })
    rerender(<RatingRequestCard key="again" />)
    expect(container).toBeEmptyDOMElement()
  })
})
