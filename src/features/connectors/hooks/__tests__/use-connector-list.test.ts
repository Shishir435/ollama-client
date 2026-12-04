import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import { useConnectorList } from "../use-connector-list"

const state = vi.hoisted(() => ({
  lists: [] as unknown[][]
}))

vi.mock("../connector-commands", () => ({
  loadConnectors: async () => state.lists.shift() ?? []
}))

describe("useConnectorList", () => {
  it("reads the list again when the stored connectors change", async () => {
    const watchers = new Map<string, () => void>()
    vi.mocked(getPlasmoStorageForKey).mockImplementation(
      () =>
        ({
          watch: (map: Record<string, () => void>) => {
            for (const [key, callback] of Object.entries(map)) {
              watchers.set(key, callback)
            }
            return true
          },
          unwatch: vi.fn()
        }) as never
    )
    state.lists = [
      [{ id: "a", status: "unreachable" }],
      [{ id: "a", status: "ok" }]
    ]

    const { result } = renderHook(() => useConnectorList())
    await waitFor(() =>
      expect(result.current.connectors).toEqual([
        { id: "a", status: "unreachable" }
      ])
    )

    act(() => watchers.get(STORAGE_KEYS.CONNECTORS.LIST)?.())
    await waitFor(() =>
      expect(result.current.connectors).toEqual([{ id: "a", status: "ok" }])
    )
  })
})
