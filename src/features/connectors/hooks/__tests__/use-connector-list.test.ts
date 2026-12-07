import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import { loadConnectors } from "../connector-commands"
import { useConnectorList } from "../use-connector-list"

vi.mock("../connector-commands", () => ({ loadConnectors: vi.fn() }))

describe("useConnectorList", () => {
  const watchers = new Map<string, () => void>()
  const load = vi.mocked(loadConnectors)
  const connector = { id: "a", status: "ok", enabled: true } as Awaited<
    ReturnType<typeof loadConnectors>
  >[number]

  beforeEach(() => {
    watchers.clear()
    load.mockReset()
    load.mockResolvedValue([connector])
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
  })

  it("reads the list again when the stored connectors change", async () => {
    const unreachable = { ...connector, status: "unreachable" } as const
    load.mockResolvedValueOnce([unreachable])

    const { result } = renderHook(() => useConnectorList())
    await waitFor(() =>
      expect(result.current.connectors).toEqual([unreachable])
    )

    act(() => watchers.get(STORAGE_KEYS.CONNECTORS.LIST)?.())
    await waitFor(() => expect(result.current.connectors).toEqual([connector]))
  })

  it.each([true, false])(
    "reports a failed read and retries (first read: %s)",
    async (firstRead) => {
      if (firstRead) load.mockRejectedValueOnce(new Error("Unavailable"))
      const { result } = renderHook(() => useConnectorList())
      if (!firstRead) {
        await waitFor(() =>
          expect(result.current.connectors).toEqual([connector])
        )
        load.mockRejectedValueOnce(new Error("Unavailable"))
        act(() => watchers.get(STORAGE_KEYS.CONNECTORS.LIST)?.())
      }
      await waitFor(() => expect(result.current.error).toBe(true))
      expect(result.current.connectors).toEqual(firstRead ? null : [connector])

      load.mockResolvedValueOnce([])
      act(() => result.current.retry())
      await waitFor(() => expect(result.current.connectors).toEqual([]))
      expect(result.current.error).toBe(false)
    }
  )
})
