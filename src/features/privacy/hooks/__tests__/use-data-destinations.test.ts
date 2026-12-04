import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useDataDestinations } from "../use-data-destinations"

const state = vi.hoisted(() => ({
  providers: [] as unknown[],
  web: { enabled: false, provider: "searxng", endpoint: "" } as Record<
    string,
    unknown
  >,
  connectors: [] as unknown[],
  updateConfig: vi.fn(),
  saveConnector: vi.fn()
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({ enabledProviders: state.providers })
}))
vi.mock("@/features/web-search/stores/web-search-config-store", () => ({
  useWebSearchConfig: () => ({
    config: state.web,
    updateConfig: state.updateConfig
  })
}))
vi.mock("@/features/connectors/hooks/connector-commands", () => ({
  loadConnectors: async () => state.connectors,
  saveConnector: state.saveConnector
}))

describe("useDataDestinations", () => {
  beforeEach(() => {
    state.providers = []
    state.web = { enabled: false, provider: "searxng", endpoint: "" }
    state.connectors = []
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

  it("turns web search and a connector off, keeping the connector's secret", async () => {
    state.web = {
      enabled: true,
      provider: "searxng",
      endpoint: "http://searx.lan"
    }
    const github = {
      id: "a",
      type: "mcp-http",
      name: "GitHub",
      url: "https://api.github.com/mcp",
      enabled: true,
      auth: { kind: "bearer" }
    }
    state.connectors = [github]
    state.saveConnector.mockResolvedValue({ ...github, enabled: false })
    const { result } = renderHook(() => useDataDestinations())
    await waitFor(() => expect(result.current.destinations).toHaveLength(2))

    const [search, connector] = result.current.destinations
    await act(() => result.current.turnOff(search as never))
    expect(state.updateConfig).toHaveBeenCalledWith({ enabled: false })

    await act(() => result.current.turnOff(connector as never))
    expect(state.saveConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a",
        enabled: false,
        secret: { state: "unchanged" }
      })
    )
    await waitFor(() =>
      expect(
        result.current.destinations.some((item) => item.kind === "connector")
      ).toBe(false)
    )
  })
})
