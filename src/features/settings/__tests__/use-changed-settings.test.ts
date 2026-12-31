import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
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
import { getTrackedSettings, useChangedSettings } from "../use-changed-settings"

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

  it("links every tracked object field to its control", () => {
    const { EMBEDDINGS, BROWSER, FILE_UPLOAD, WEB_SEARCH } = STORAGE_KEYS
    const fields = Object.fromEntries(
      getTrackedSettings()
        .filter(({ field }) => field !== undefined)
        .map(({ storageKey, field, entry }) => [
          `${storageKey}.${field}`,
          entry.id
        ])
    )
    expect(fields).toEqual({
      [`${STORAGE_KEYS.THEME.APPEARANCE}.palette`]: "color-theme",
      [`${STORAGE_KEYS.THEME.APPEARANCE}.accent`]: "accent-color",
      [`${STORAGE_KEYS.THEME.APPEARANCE}.density`]: "interface-density",
      [`${STORAGE_KEYS.THEME.APPEARANCE}.fontSize`]: "chat-font-size",
      [`${STORAGE_KEYS.THEME.APPEARANCE}.layout`]: "message-layout",
      [`${STORAGE_KEYS.THEME.APPEARANCE}.corners`]: "corner-radius",
      [`${STORAGE_KEYS.THEME.APPEARANCE}.syntax`]: "code-appearance",
      [`${EMBEDDINGS.CONFIG}.useReranking`]: "use-reranking",
      [`${EMBEDDINGS.CONFIG}.defaultSearchLimit`]: "search-limit-topk",
      [`${EMBEDDINGS.CONFIG}.minRerankScore`]: "min-rerank-score",
      [`${EMBEDDINGS.CONFIG}.chunkSize`]: "chunk-size",
      [`${EMBEDDINGS.CONFIG}.chunkOverlap`]: "chunk-overlap",
      [`${EMBEDDINGS.CONFIG}.chunkingStrategy`]: "chunking-strategy",
      [`${EMBEDDINGS.CONFIG}.maxEmbeddingsPerFile`]: "max-embeddings-per-file",
      [`${EMBEDDINGS.CONFIG}.maxStorageSize`]: "max-storage-size",
      [`${EMBEDDINGS.CONFIG}.autoCleanup`]: "auto-cleanup",
      [`${EMBEDDINGS.CONFIG}.cleanupDaysOld`]: "cleanup-days-old",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.enabled`]:
        "content-extraction-enabled",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.contentScraper`]:
        "content-scraper",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.scrollStrategy`]:
        "scroll-strategy",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.scrollDepth`]: "scroll-depth",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.selectionActionsEnabled`]:
        "selection-actions-enabled",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.selectionActionsMinChars`]:
        "selection-actions-min-chars",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.scrollDelay`]: "scroll-delay",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.mutationObserverTimeout`]:
        "mutation-timeout",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.networkIdleTimeout`]:
        "network-timeout",
      [`${BROWSER.CONTENT_EXTRACTION_CONFIG}.maxWaitTime`]: "max-wait",
      [`${FILE_UPLOAD.CONFIG}.autoEmbedFiles`]: "auto-embed-files",
      [`${FILE_UPLOAD.CONFIG}.maxFileSize`]: "max-file-size-mb",
      [`${WEB_SEARCH.CONFIG}.enabled`]: "web-search-enabled",
      [`${WEB_SEARCH.CONFIG}.readPages`]: "web-search-read-pages",
      [`${WEB_SEARCH.CONFIG}.count`]: "web-search-result-count",
      [`${WEB_SEARCH.CONFIG}.safeSearch`]: "web-search-safe-search"
    })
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

  it("follows a large setting saved under its overflow key", async () => {
    const key = STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG
    const { result } = renderHook(() => useChangedSettings())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.changed).toEqual([])

    stored.set(key, { scrollDelay: 987654 })
    const listeners = vi
      .mocked(browser.storage.onChanged.addListener)
      .mock.calls.map(([listener]) => listener)
    act(() => {
      for (const listener of listeners) {
        listener(
          { [STORAGE_KEYS.PORTABLE_OVERFLOW[key]]: { newValue: "{}" } },
          "local"
        )
      }
    })

    await waitFor(() =>
      expect(result.current.changed.map((item) => item.field)).toEqual([
        "scrollDelay"
      ])
    )
  })
})
