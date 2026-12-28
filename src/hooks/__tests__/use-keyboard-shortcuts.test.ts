import { renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"

vi.mock("@/stores/shortcut-store", () => ({
  useShortcutStore: () => ({
    shortcuts: { stopGeneration: { key: "Escape" } }
  })
}))

import { useKeyboardShortcuts } from "../use-keyboard-shortcuts"

const press = (init: KeyboardEventInit = {}, used = false) => {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    cancelable: true,
    ...init
  })
  if (used) event.preventDefault()
  window.dispatchEvent(event)
}

it("leaves a key alone that a menu used or that ends a word being composed", () => {
  const stop = vi.fn()
  renderHook(() => useKeyboardShortcuts({ stopGeneration: stop }))
  press({}, true)
  press({ isComposing: true })
  expect(stop).not.toHaveBeenCalled()
  press()
  expect(stop).toHaveBeenCalledOnce()
})
