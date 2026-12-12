import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSetting } from "@/hooks/use-setting"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { readNativeIndexState } from "@/lib/embeddings/native/state"
import {
  getPlasmoStorageForKey,
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { SETTINGS } from "@/lib/storage/settings"
import {
  DEFAULT_WEB_SEARCH_CONFIG,
  setWebSearchConfig,
  type WebSearchProviderConfig
} from "@/lib/tools/web-search"
import { extensionRpcClient } from "@/protocol/extension-client"
import { useDataDestinations } from "../use-data-destinations"

const state = vi.hoisted(() => ({
  providers: [] as unknown[],
  model: "",
  providersKnown: true,
  providersReadFailed: false,
  web: { enabled: false, provider: "searxng", endpoint: "" } as Record<
    string,
    unknown
  >,
  connectors: [] as unknown[],
  setConnectorEnabled: vi.fn()
}))

vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: { call: vi.fn() }
}))
vi.mock("@/lib/embeddings/native/state", () => ({
  readNativeIndexState: vi.fn()
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({
    enabledProviders: state.providers,
    selectedProviderId: "ollama",
    selectedModel: state.model,
    providersKnown: state.providersKnown,
    providersReadFailed: state.providersReadFailed,
    refresh: vi.fn()
  })
}))
vi.mock(
  "@/features/web-search/stores/web-search-config-store",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/features/web-search/stores/web-search-config-store")
    >()),
    useWebSearchConfig: () => ({ config: state.web })
  })
)
vi.mock("@/features/connectors/hooks/connector-commands", () => ({
  loadConnectors: async () => state.connectors,
  setConnectorEnabled: state.setConnectorEnabled
}))

describe("useDataDestinations", () => {
  beforeEach(() => {
    state.model = ""
    state.providers = []
    state.providersKnown = true
    state.providersReadFailed = false
    state.web = { enabled: false, provider: "searxng", endpoint: "" }
    state.connectors = []
    vi.mocked(readNativeIndexState).mockResolvedValue({
      mode: "external"
    } as never)
    vi.mocked(extensionRpcClient.call).mockResolvedValue({
      embeddingDestinations: []
    } as never)
  })

  it("shows a cloud destination even when Ollama runs on localhost", async () => {
    state.providers = [
      { id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434" }
    ]
    state.model = "gpt-oss:120b-cloud"
    const { result, rerender } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.offDevice).toMatchObject([
      { host: "ollama.com", scope: "internet" }
    ])
    state.model = "llama3:8b"
    rerender()
    expect(result.current.offDevice).toEqual([])
  })

  it("drops the cloud destination once the selected provider is disabled", async () => {
    state.model = "gpt-oss:120b-cloud"
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.offDevice).toEqual([])
  })

  it("places each provider on this computer, the network or the internet by its address", async () => {
    state.providers = [
      { id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434" },
      {
        id: "custom:lan",
        name: "Desk",
        baseUrl: "http://192.168.1.51:11434/v1"
      },
      {
        id: "custom:or",
        name: "OpenRouter",
        baseUrl: "https://user:secret@openrouter.ai/api/v1?key=1"
      }
    ]
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(
      result.current.destinations.map(({ name, host, scope }) => ({
        name,
        host,
        scope
      }))
    ).toEqual([
      { name: "Ollama", host: "localhost:11434", scope: "device" },
      { name: "Desk", host: "192.168.1.51:11434", scope: "network" },
      { name: "OpenRouter", host: "openrouter.ai", scope: "internet" }
    ])
    expect(result.current.offDevice.map((item) => item.name)).toEqual([
      "Desk",
      "OpenRouter"
    ])
  })

  it("never reports nothing leaving before the provider list is read", async () => {
    state.providersKnown = false
    const { result, rerender } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.connectorReadFailed).toBe(false))
    await act(async () => {})
    expect(result.current.loading).toBe(true)

    state.providersReadFailed = true
    rerender()
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.providerReadFailed).toBe(true)
  })

  it("lists disabled embedding providers and fallbacks without duplicating chat providers", async () => {
    const local = {
      id: "ollama",
      name: "Ollama",
      baseUrl: "http://localhost:11434"
    }
    const remote = {
      id: "custom:embed",
      name: "Remote embeddings",
      origin: "https://example.test"
    }
    state.providers = [local]
    vi.mocked(extensionRpcClient.call).mockResolvedValue({
      embeddingDestinations: [
        remote,
        { id: local.id, name: local.name, origin: local.baseUrl },
        remote
      ]
    } as never)
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.destinations).toMatchObject([
      { id: "provider:ollama", embedding: "also" },
      { id: "provider:custom:embed", host: "example.test", embedding: "only" }
    ])
    expect(result.current.offDevice).toHaveLength(1)
  })

  it("refreshes the embedding destination when the routing settings change", async () => {
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.offDevice).toEqual([])

    vi.mocked(extensionRpcClient.call).mockResolvedValue({
      embeddingDestinations: [
        { id: "custom:new", name: "New route", origin: "https://new.example" }
      ]
    } as never)
    act(() => {
      for (const [listener] of vi.mocked(browser.storage.onChanged.addListener)
        .mock.calls) {
        listener({ [STORAGE_KEYS.EMBEDDINGS.CONFIG]: { newValue: {} } }, "sync")
      }
    })
    await waitFor(() => {
      expect(result.current.offDevice).toMatchObject([{ host: "new.example" }])
    })
  })

  it("does not resolve external routes when embeddings are bundled", async () => {
    vi.mocked(readNativeIndexState).mockResolvedValue({
      mode: "bundled"
    } as never)
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(extensionRpcClient.call).not.toHaveBeenCalled()
    expect(result.current.offDevice).toEqual([])
  })

  it("marks provider destinations unreadable when the embedding plan fails", async () => {
    vi.mocked(extensionRpcClient.call).mockRejectedValue(
      new Error("Storage unavailable")
    )
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.providerReadFailed).toBe(true))
    expect(result.current.loading).toBe(false)
  })

  it("lists web search only while it is on, and only enabled connectors", async () => {
    state.web = {
      enabled: true,
      provider: "searxng",
      endpoint: "http://searx.lan:8888"
    }
    state.connectors = [
      {
        id: "a",
        name: "GitHub",
        url: "https://api.github.com/mcp",
        enabled: true
      },
      { id: "b", name: "Off", url: "https://off.example/mcp", enabled: false }
    ]
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    await waitFor(() =>
      expect(result.current.destinations.map((item) => item.kind)).toEqual([
        "web-search",
        "connector"
      ])
    )
    expect(result.current.destinations[0]).toMatchObject({
      host: "searx.lan:8888",
      scope: "network"
    })
    expect(result.current.destinations[1]).toMatchObject({
      name: "GitHub",
      host: "api.github.com"
    })
  })

  it("lists the selected hosted backend even with a saved SearXNG endpoint", async () => {
    state.web = {
      enabled: true,
      provider: "bing",
      endpoint: "http://searx.lan:8888"
    }
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.destinations[0]).toMatchObject({
      id: "web-search:bing",
      host: "www.bing.com",
      scope: "internet"
    })
  })

  it.each(["setWebSearchConfig", "useSetting"])(
    "turns off search after a concurrent save via %s",
    async (writer) => {
      const key = STORAGE_KEYS.WEB_SEARCH.CONFIG
      const old: WebSearchProviderConfig = {
        ...DEFAULT_WEB_SEARCH_CONFIG,
        enabled: true,
        provider: "searxng",
        endpoint: "http://searx.lan"
      }
      const edited = {
        ...old,
        endpoint: "https://searx.example",
        apiKey: "new-key"
      }
      state.web = { ...old }
      let stored = old
      let releaseSave!: () => void
      const pending = new Promise<void>((resolve) => {
        releaseSave = resolve
      })
      vi.mocked(getPlasmoStoredValue).mockImplementation(
        async () => stored as never
      )
      vi.mocked(setPlasmoStoredValue).mockImplementation(async (_key, next) => {
        if ((next as WebSearchProviderConfig).enabled) await pending
        stored = next as WebSearchProviderConfig
      })
      const { result } = renderHook(() => ({
        privacy: useDataDestinations(),
        settings: useSetting(SETTINGS.WEB_SEARCH_CONFIG)
      }))
      await waitFor(() => expect(result.current.privacy.loading).toBe(false))

      let save: Promise<void> | undefined
      act(() => {
        if (writer === "useSetting") result.current.settings[1](edited)
        else save = setWebSearchConfig(edited)
      })
      try {
        await waitFor(() =>
          expect(setPlasmoStoredValue).toHaveBeenCalledWith(key, edited)
        )
        await act(async () => {
          const turnOff = result.current.privacy.turnOff(
            result.current.privacy.destinations[0]
          )
          await Promise.resolve()
          releaseSave()
          await turnOff
          await save
        })
        expect(stored).toEqual({ ...edited, enabled: false })
      } finally {
        releaseSave()
        vi.mocked(setPlasmoStoredValue).mockReset()
        vi.mocked(getPlasmoStoredValue).mockReset()
      }
    }
  )

  it.each([false, true])(
    "applies a connector turn-off only before a newer list read (refresh: %s)",
    async (refresh) => {
      const connector = {
        id: "a",
        name: "GitHub",
        url: "https://api.github.com/mcp",
        enabled: true
      }
      let reload: (() => void) | undefined
      vi.mocked(getPlasmoStorageForKey).mockReturnValueOnce({
        watch: (watch: Record<string, () => void>) => {
          reload = watch[STORAGE_KEYS.CONNECTORS.LIST]
        },
        unwatch: vi.fn()
      } as never)
      state.connectors = [connector]
      let finish!: (value: unknown) => void
      state.setConnectorEnabled.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        })
      )
      const { result } = renderHook(() => useDataDestinations())
      await waitFor(() =>
        expect(result.current.destinations[0]?.name).toBe("GitHub")
      )

      const turnOff = result.current.turnOff(result.current.destinations[0])
      expect(state.setConnectorEnabled).toHaveBeenCalledWith("a", false)
      if (refresh) {
        state.connectors = [{ ...connector, name: "GitHub (updated)" }]
        act(() => reload?.())
        await waitFor(() =>
          expect(result.current.destinations[0]?.name).toBe("GitHub (updated)")
        )
      }
      await act(async () => {
        finish({ ...connector, enabled: false })
        await turnOff
      })
      expect(result.current.destinations.map((item) => item.name)).toEqual(
        refresh ? ["GitHub (updated)"] : []
      )
    }
  )
})
