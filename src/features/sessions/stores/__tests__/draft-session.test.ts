import { describe, expect, it, vi } from "vitest"

vi.mock("../chat-session-store", () => ({
  chatSessionStore: { getState: () => ({ createSession: vi.fn() }) }
}))

import { createDraftSession } from "../draft-session"

describe("createDraftSession", () => {
  it("shares one creation between callers while it is pending, then starts afresh", async () => {
    let made = 0
    const create = vi.fn(async () => `chat-${++made}`)
    const [first, second] = await Promise.all([
      createDraftSession(create),
      createDraftSession(create)
    ])
    expect(first).toBe("chat-1")
    expect(second).toBe("chat-1")
    expect(await createDraftSession(create)).toBe("chat-2")
    expect(create).toHaveBeenCalledTimes(2)
  })
})
