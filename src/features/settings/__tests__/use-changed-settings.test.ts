import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  DEFAULT_EMBEDDING_CONFIG,
  DEFAULT_GROUNDED_ONLY_MODE,
  STORAGE_KEYS
} from "@/lib/constants"
import {
  getPlasmoStorageForKey,
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { useChangedSettings } from "../use-changed-settings"

const stored = new Map<string, unknown>()
const watchers = new Map<string, () => void>()

describe("useChangedSettings", () => {
  beforeEach(() => {
    stored.clear()
    watchers.clear()
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) =>
      stored.get(key)
    )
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

  it("lists a changed switch and a changed field inside a config object", async () => {
    stored.set(
      STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE,
      !DEFAULT_GROUNDED_ONLY_MODE
    )
    stored.set(STORAGE_KEYS.EMBEDDINGS.CONFIG, {
      ...DEFAULT_EMBEDDING_CONFIG,
      chunkSize: DEFAULT_EMBEDDING_CONFIG.chunkSize + 100
    })

    const { result } = renderHook(() => useChangedSettings())

    await waitFor(() => expect(result.current.loading).toBe(false))
    const ids = result.current.changed.map(
      (item) => `${item.storageKey}.${item.field ?? ""}`
    )
    expect(ids).toEqual(
      expect.arrayContaining([
        `${STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE}.`,
        `${STORAGE_KEYS.EMBEDDINGS.CONFIG}.chunkSize`
      ])
    )
    expect(ids).not.toContain(`${STORAGE_KEYS.EMBEDDINGS.CONFIG}.useReranking`)
    expect(
      result.current.changed.find((item) => item.field === "chunkSize")?.entry
        .id
    ).toBe("chunk-size")
  })

  it("opens each changed field's own control, and tracks turning web search on", async () => {
    stored.set(STORAGE_KEYS.EMBEDDINGS.CONFIG, {
      ...DEFAULT_EMBEDDING_CONFIG,
      useReranking: !DEFAULT_EMBEDDING_CONFIG.useReranking
    })
    stored.set(STORAGE_KEYS.WEB_SEARCH.CONFIG, {
      provider: "bing",
      enabled: true
    })

    const { result } = renderHook(() => useChangedSettings())

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.changed.map((item) => item.entry.id).sort()).toEqual([
      "use-reranking",
      "web-search-enabled"
    ])
  })

  it("follows storage and writes the default back on reset", async () => {
    const { result } = renderHook(() => useChangedSettings())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.changed).toEqual([])

    stored.set(
      STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE,
      !DEFAULT_GROUNDED_ONLY_MODE
    )
    act(() => watchers.get(STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE)?.())
    await waitFor(() => expect(result.current.changed).toHaveLength(1))

    await act(() => result.current.reset(result.current.changed))
    expect(setPlasmoStoredValue).toHaveBeenCalledWith(
      STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE,
      DEFAULT_GROUNDED_ONLY_MODE
    )
  })
})
