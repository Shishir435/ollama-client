import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_EXCLUDE_URLS, STORAGE_KEYS } from "@/lib/constants"
import { type StatusCheck, useStatusChecks } from "../use-status-checks"

const state = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  connectors: [] as unknown[],
  readFailed: false,
  webEnabled: false,
  selectedModel: ""
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: (descriptor: { key: string; defaultValue?: unknown }) => [
    state.settings.has(descriptor.key)
      ? state.settings.get(descriptor.key)
      : descriptor.defaultValue
  ]
}))
vi.mock("@/features/model/hooks/use-connection-health", () => ({
  useConnectionHealth: () => ({
    providerTone: "success",
    providerLabel: "Ready",
    embeddingTone: "success",
    embeddingText: "Bundled"
  })
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({
    selectedModel: state.selectedModel,
    selectedProviderId: "ollama",
    providerCatalogs: { ollama: { providerName: "Home Ollama" } }
  })
}))
vi.mock("@/features/web-search/stores/web-search-config-store", () => ({
  useWebSearchConfig: () => ({
    config: { enabled: state.webEnabled, provider: "searxng" }
  })
}))
vi.mock("@/features/connectors/hooks/connector-commands", () => ({
  loadConnectors: async () => {
    if (state.readFailed) throw new Error("Unavailable")
    return state.connectors
  }
}))

const connector = (status: string, enabled = true) => ({
  id: status,
  name: `server-${status}`,
  enabled,
  status,
  tools: [
    { name: "a", enabled: true },
    { name: "b", enabled: false }
  ]
})

const byId = (checks: StatusCheck[], id: StatusCheck["id"]): StatusCheck => {
  const found = checks.find((check) => check.id === id)
  if (!found) throw new Error(`No ${id} check`)
  return found
}

describe("useStatusChecks", () => {
  beforeEach(() => {
    state.settings.clear()
    state.connectors = []
    state.readFailed = false
    state.webEnabled = false
    state.selectedModel = ""
  })

  it("names the chat model and the server it runs on", () => {
    state.selectedModel = "qwen3:8b"
    const { result } = renderHook(() =>
      useStatusChecks({ agentAvailable: false })
    )
    expect(byId(result.current.checks, "chat").detail).toBe(
      'settings.status.chat.detail:{"model":"qwen3:8b","provider":"Home Ollama","status":"Ready"}'
    )
  })

  it("reports switches that are off as off, not as problems", async () => {
    state.settings.set(STORAGE_KEYS.BROWSER.TABS_ACCESS, false)
    const { result } = renderHook(() =>
      useStatusChecks({ agentAvailable: false })
    )
    await waitFor(() =>
      expect(byId(result.current.checks, "tools").tone).toBe("off")
    )
    expect(byId(result.current.checks, "pages").tone).toBe("off")
    expect(byId(result.current.checks, "web").tone).toBe("off")
    expect(result.current.checks.some((check) => check.id === "agent")).toBe(
      false
    )
    expect(result.current.attention).toEqual([])
  })

  it("counts only the sites the user excluded, beyond the built-in ones", () => {
    state.settings.set(STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS, [
      ...DEFAULT_EXCLUDE_URLS,
      "mail\\.example\\.com"
    ])
    const { result } = renderHook(() =>
      useStatusChecks({ agentAvailable: true })
    )
    expect(byId(result.current.checks, "pages").detail).toBe(
      'settings.status.pages.on_excluded:{"count":1}'
    )
    expect(byId(result.current.checks, "agent").tab).toBe("agent")
  })

  it("reports a failed connector read as a warning and can retry", async () => {
    state.readFailed = true
    const { result } = renderHook(() =>
      useStatusChecks({ agentAvailable: false })
    )
    await waitFor(() =>
      expect(byId(result.current.checks, "tools")).toMatchObject({
        tone: "warning",
        detail: "settings.connectors.list_read_failed"
      })
    )
    state.readFailed = false
    act(() => result.current.retryConnectors())
    await waitFor(() =>
      expect(byId(result.current.checks, "tools").tone).toBe("off")
    )
  })

  it("flags a connector that stopped answering and counts enabled tools", async () => {
    state.connectors = [
      connector("ok"),
      connector("unreachable"),
      connector("ok", false)
    ]
    const { result } = renderHook(() =>
      useStatusChecks({ agentAvailable: false })
    )
    await waitFor(() =>
      expect(byId(result.current.checks, "tools").tone).toBe("warning")
    )
    expect(byId(result.current.checks, "tools").detail).toContain(
      "server-unreachable"
    )
    expect(result.current.attention.map((check) => check.id)).toEqual(["tools"])

    state.connectors = [connector("ok")]
    const healthy = renderHook(() => useStatusChecks({ agentAvailable: false }))
    await waitFor(() =>
      expect(byId(healthy.result.current.checks, "tools").detail).toBe(
        'settings.status.tools.on:{"count":1,"tools":1}'
      )
    )
  })
})
