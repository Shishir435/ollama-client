import { describe, expect, it } from "vitest"
import { KNOWLEDGE_SETTINGS } from "@/lib/storage/knowledge-settings"

describe("knowledge settings", () => {
  it("rejects malformed values", () => {
    expect(
      KNOWLEDGE_SETTINGS.RETRIEVAL_TOP_K.parser?.safeParse(2.5).success
    ).toBe(false)
    expect(
      KNOWLEDGE_SETTINGS.MAX_CONTEXT_SIZE.parser?.safeParse(-1).success
    ).toBe(false)
    expect(KNOWLEDGE_SETTINGS.ACTIVE_SET.parser?.safeParse("").success).toBe(
      false
    )
  })

  it("accepts a stored count of passages", () => {
    expect(
      KNOWLEDGE_SETTINGS.RETRIEVAL_TOP_K.parser?.safeParse(8).success
    ).toBe(true)
  })
})
