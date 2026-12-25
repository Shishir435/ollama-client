import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_MODEL_CONFIG } from "@/lib/constants"
import { ModelPerformanceCard } from "../model-performance-card"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

describe("ModelPerformanceCard", () => {
  afterEach(() => vi.useRealTimers())

  it("does not flush partial keep_alive values while typing", () => {
    const updateConfig = vi.fn()
    const { unmount } = render(
      <ModelPerformanceCard
        config={DEFAULT_MODEL_CONFIG}
        updateConfig={updateConfig}
      />
    )

    const keepAlive = screen.getByLabelText(
      "settings.model.runtime.keep_alive_label"
    )
    fireEvent.change(keepAlive, { target: { value: "5" } })
    fireEvent.change(keepAlive, { target: { value: "5m" } })

    expect(updateConfig).not.toHaveBeenCalled()

    unmount()

    expect(updateConfig).toHaveBeenCalledTimes(1)
    expect(updateConfig).toHaveBeenCalledWith({ keep_alive: "5m" })
  })

  it("never saves over a stored keep_alive that loads after the first render", () => {
    vi.useFakeTimers()
    const updateConfig = vi.fn()
    const card = (keep_alive?: string) => (
      <ModelPerformanceCard
        config={{ ...DEFAULT_MODEL_CONFIG, keep_alive }}
        updateConfig={updateConfig}
      />
    )
    const { rerender, unmount } = render(card())
    rerender(card("30m"))
    act(() => vi.advanceTimersByTime(2_000))
    const field = screen.getByLabelText(
      "settings.model.runtime.keep_alive_label"
    )
    expect(field).toHaveValue("30m")
    fireEvent.blur(field)
    unmount()

    expect(updateConfig).not.toHaveBeenCalled()
  })

  it("saves a typed value once, and an emptied field as unset", () => {
    vi.useFakeTimers()
    const updateConfig = vi.fn()
    render(
      <ModelPerformanceCard
        config={{ ...DEFAULT_MODEL_CONFIG, keep_alive: "30m" }}
        updateConfig={updateConfig}
      />
    )
    const field = screen.getByLabelText(
      "settings.model.runtime.keep_alive_label"
    )
    fireEvent.change(field, { target: { value: "300" } })
    act(() => vi.advanceTimersByTime(500))
    fireEvent.blur(field)
    expect(updateConfig).toHaveBeenCalledExactlyOnceWith({ keep_alive: 300 })

    fireEvent.change(field, { target: { value: "" } })
    fireEvent.blur(field)
    expect(updateConfig).toHaveBeenLastCalledWith({ keep_alive: undefined })
  })

  it("saves an unfinished edit to the model it was typed for", () => {
    const forA = vi.fn()
    const forB = vi.fn()
    const card = (model: string, updateConfig: typeof forA) => (
      <ModelPerformanceCard
        key={model}
        config={DEFAULT_MODEL_CONFIG}
        updateConfig={updateConfig}
      />
    )
    const { rerender } = render(card("a", forA))
    fireEvent.change(
      screen.getByLabelText("settings.model.runtime.keep_alive_label"),
      { target: { value: "30m" } }
    )
    rerender(card("b", forB))

    expect(forA).toHaveBeenCalledExactlyOnceWith({ keep_alive: "30m" })
    expect(forB).not.toHaveBeenCalled()
    expect(
      screen.getByLabelText("settings.model.runtime.keep_alive_label")
    ).toHaveValue("")
  })
})
