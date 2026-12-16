import { describe, expect, it } from "vitest"
import { anySignal } from "../any-signal"

describe("anySignal", () => {
  it("aborts with the first source's reason", () => {
    const a = new AbortController()
    const b = new AbortController()
    const combined = anySignal([a.signal, b.signal])
    expect(combined.aborted).toBe(false)
    b.abort("stop")
    expect(combined.aborted).toBe(true)
    expect(combined.reason).toBe("stop")
  })

  it("starts aborted when a source already is", () => {
    const a = new AbortController()
    a.abort("early")
    const combined = anySignal([new AbortController().signal, a.signal])
    expect(combined.reason).toBe("early")
  })
})
