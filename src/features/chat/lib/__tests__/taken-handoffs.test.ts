import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ ids: undefined as unknown }))
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStorageForKey: () => ({
    get: async () => mocks.ids,
    set: async (_key: string, ids: string[]) => {
      await Promise.resolve()
      mocks.ids = ids
    }
  })
}))

import { isHandoffTaken, recordHandoffTaken } from "../taken-handoffs"

beforeEach(() => {
  mocks.ids = undefined
})

describe("the list of used selections", () => {
  it("keeps both of two recorded at the same moment", async () => {
    await Promise.all([recordHandoffTaken("a"), recordHandoffTaken("b")])
    expect(await isHandoffTaken("a")).toBe(true)
    expect(await isHandoffTaken("b")).toBe(true)
    expect(await isHandoffTaken("c")).toBe(false)
  })

  it("stays short, dropping the oldest", async () => {
    for (let id = 0; id < 25; id++) await recordHandoffTaken(String(id))
    expect(mocks.ids).toHaveLength(20)
    expect(await isHandoffTaken("24")).toBe(true)
    expect(await isHandoffTaken("4")).toBe(false)
  })
})
