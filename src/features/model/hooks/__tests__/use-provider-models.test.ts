import { RpcMethod } from "@ollama-client/contracts/rpc"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useWorkspaceStore } from "@/features/workspaces/store"
import { useSetting } from "@/hooks/use-setting"
import { createAppError } from "@/lib/error-utils"
import { ONBOARDING_STATE_SETTING } from "@/lib/onboarding/state"
import { getProviderCapabilities } from "@/lib/providers/capabilities"
import { ProviderFactory } from "@/lib/providers/factory"
import { ProviderManager } from "@/lib/providers/manager"
import { ProviderId } from "@/lib/providers/types"
import { queryKeys } from "@/lib/query-keys"
import { writeSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { emptyCatalog } from "@/lib/workspaces/catalog"
import { extensionRpcClient } from "@/protocol/extension-client"
import { useProviderModels } from "../use-provider-models"

const { mockModelList, mockOllamaProvider, mockProviderConfig } = vi.hoisted(
  () => {
    const models = [
      {
        name: "llama3:latest",
        model: "llama3:latest",
        size: 0,
        details: { family: "llama" }
      },
      {
        name: "mistral:latest",
        model: "mistral:latest",
        size: 0,
        details: { family: "mistral" }
      }
    ]
    const ollamaProvider = {
      id: "ollama",
      config: {
        id: "ollama",
        type: "ollama",
        enabled: true,
        baseUrl: "http://localhost:11434",
        name: "Ollama"
      },
      capabilities: {
        chat: true,
        embeddings: true,
        modelDiscovery: true,
        modelDetails: true,
        modelPull: true,
        modelUnload: true,
        modelDelete: true,
        providerVersion: true,
        toolCalling: false
      },
      getModels: vi.fn().mockResolvedValue(models),
      streamChat: vi.fn()
    }
    return {
      mockModelList: models,
      mockOllamaProvider: ollamaProvider,
      mockProviderConfig: [ollamaProvider.config] // Stable reference
    }
  }
)

const storedProviders = vi.hoisted(() => ({ current: [] as unknown[] }))
vi.mock("../use-stored-provider-config", () => ({
  useStoredProviderConfig: () => storedProviders.current
}))

// Mock dependencies
vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoDeviceStorage: {},
  plasmoSyncStorage: {
    get: vi.fn().mockResolvedValue(undefined),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    watch: vi.fn().mockReturnValue(() => {})
  }
}))

vi.mock("@/hooks/use-setting", () => ({
  useSetting: vi.fn((descriptor) => [
    descriptor.defaultValue,
    vi.fn().mockResolvedValue(undefined),
    { isLoading: false }
  ])
}))

/** What storage holds, which the hook reads before it saves a choice itself. */
const stored = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: vi.fn(
    async (setting: { key: string; defaultValue: unknown }) =>
      stored.get(setting.key) ?? setting.defaultValue
  ),
  writeSetting: vi.fn(async (setting: { key: string }, value: unknown) => {
    stored.set(setting.key, value)
  }),
  removeSetting: vi.fn(async (setting: { key: string }) => {
    stored.delete(setting.key)
  })
}))

vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: {
    getProvider: vi.fn().mockResolvedValue(mockOllamaProvider)
  }
}))

vi.mock("@/lib/providers/manager", () => ({
  ProviderManager: {
    getProviders: vi.fn().mockResolvedValue([mockOllamaProvider.config]),
    getProviderConfig: vi.fn().mockResolvedValue(mockOllamaProvider.config)
  }
}))

vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: {
    call: vi.fn()
  }
}))

vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: {
      sendMessage: vi.fn()
    }
  }
}))

// Prevent the shared singleton from leaking state between tests.
vi.mock("@/lib/query-client", () => ({
  queryClient: new QueryClient({
    defaultOptions: { queries: { retry: false } }
  })
}))

// Mock fetch globally
global.fetch = vi.fn()

const createWrapper = (
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
) => {
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children)
}

/**
 * The hook asks the background which providers exist, then asks for each
 * provider's models separately, so a single blanket mock would answer both
 * with the same shape.
 */
const mockRpc = (
  modelsResult: unknown,
  providers: unknown[] = [{ ...mockOllamaProvider.config, hasApiKey: false }]
) => {
  vi.mocked(extensionRpcClient.call).mockImplementation((async (
    method: RpcMethod
  ) =>
    method === RpcMethod.ProvidersList
      ? { providers }
      : method === RpcMethod.ProvidersToggleCloudModels
        ? { enabled: true }
        : modelsResult) as never)
}

describe("useProviderModels", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stored.clear()
    vi.mocked(useSetting).mockImplementation(((descriptor: {
      defaultValue: unknown
    }) => [
      descriptor === ONBOARDING_STATE_SETTING
        ? { stage: "complete" }
        : descriptor.defaultValue,
      vi.fn().mockResolvedValue(undefined),
      { isLoading: false }
    ]) as never)
    storedProviders.current = mockProviderConfig
    vi.mocked(ProviderFactory.getProvider).mockResolvedValue(
      mockOllamaProvider as any
    )
    vi.mocked(ProviderManager.getProviders).mockResolvedValue([
      mockOllamaProvider.config as any
    ])
    vi.mocked(ProviderManager.getProviderConfig).mockResolvedValue(
      mockOllamaProvider.config as any
    )
    mockRpc({ models: mockModelList, failures: [] })
    vi.mocked(fetch).mockImplementation(async (url) => {
      const urlStr = url.toString()
      if (urlStr.includes("/api/version")) {
        return {
          ok: true,
          json: async () => ({ version: "0.1.23" })
        } as Response
      }
      if (urlStr.includes("/api/delete")) {
        return { ok: true } as Response
      }
      return { ok: true, json: async () => ({}) } as Response
    })
  })

  describe("fetchModels", () => {
    it("should fetch models successfully", async () => {
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      // Wait for loading to finish
      await waitFor(
        () => {
          expect(result.current.isLoading).toBe(false)
        },
        { timeout: 5000 }
      )

      expect(result.current.models).toHaveLength(2)
      expect(result.current.models?.[0].name).toBe("llama3:latest")
      expect(result.current.status).toBe("ready")
      expect(result.current.selectedProviderCapabilities).toEqual(
        getProviderCapabilities(ProviderId.OLLAMA)
      )
    })

    it("polls a local provider's catalog but not a remote one's", async () => {
      const remote = {
        id: "custom:openai:remote",
        type: "openai",
        enabled: true,
        baseUrl: "https://router.example.com/v1",
        name: "Remote",
        hasApiKey: true
      }
      mockRpc({ models: [], failures: [] }, [
        { ...mockOllamaProvider.config, hasApiKey: false },
        remote
      ])
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper(queryClient)
      })
      const interval = (providerId: string) =>
        queryClient
          .getQueryCache()
          .findAll({ queryKey: queryKeys.model.providerModels(providerId) })[0]
          ?.observers[0]?.options.refetchInterval
      await waitFor(() => expect(interval("ollama")).toBe(60_000))
      expect(result.current.isLoading).toBe(false)
      expect(interval(remote.id)).toBe(false)
    })

    it("returns a large remote catalog without writing model mappings", async () => {
      const remoteModels = Array.from({ length: 455 }, (_, index) => ({
        name: `remote/model-${index}`,
        model: `remote/model-${index}`,
        size: 0,
        providerId: "custom:openai:remote",
        details: { family: "remote" }
      }))
      mockRpc({
        models: [
          { ...mockModelList[0], providerId: ProviderId.OLLAMA },
          ...remoteModels
        ],
        failures: []
      })

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.status).toBe("ready")
      expect(result.current.models).toHaveLength(456)
      expect(result.current.models.at(-1)?.name).toBe("remote/model-454")
    })

    it("reports only the providers that contributed nothing", async () => {
      mockRpc({
        models: [{ ...mockModelList[0], providerId: ProviderId.OLLAMA }],
        failures: [
          {
            providerId: "custom:openai:silent",
            providerName: "Silent",
            code: "request_failed"
          },
          {
            providerId: "custom:openai:manual",
            providerName: "Manual",
            code: "discovery_unavailable"
          }
        ]
      })

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      // The provider whose declared ids carried the list has models on screen,
      // so there is nothing to warn about.
      expect(result.current.unavailableProviders).toEqual([
        {
          providerId: "custom:openai:silent",
          providerName: "Silent",
          code: "request_failed"
        }
      ])
    })

    it("marks only server-listed ids as discovered, whether or not they are declared", async () => {
      mockRpc(
        {
          models: [
            { name: "both", providerId: "ollama" },
            { name: "only-declared", providerId: "ollama", declared: true }
          ],
          failures: []
        },
        [
          {
            ...mockOllamaProvider.config,
            customModels: ["both", "only-declared"],
            hasApiKey: false
          }
        ]
      )
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })
      const state = result.current.providerCatalogs.ollama.state
      if (state.status !== "listed") throw new Error("expected listed")
      expect([...state.modelNames].sort()).toEqual(["both", "only-declared"])
      expect([...state.discoveredNames]).toEqual(["both"])
    })

    it("lists a provider whose question timed out as unverified, never as unreachable", async () => {
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod
      ) => {
        if (method === RpcMethod.ProvidersList) {
          return {
            providers: [{ ...mockOllamaProvider.config, hasApiKey: false }]
          }
        }
        throw createAppError("timed out", { kind: "network" })
      }) as never)
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })
      await waitFor(() => {
        expect(result.current.unverifiedProviders).toHaveLength(1)
      })
      expect(result.current.unverifiedProviders[0]).toMatchObject({
        providerId: "ollama",
        code: "unverified"
      })
      expect(result.current.unavailableProviders).toEqual([])
    })

    it("replaces a cached failure with request_failed when a refetch fails outright", async () => {
      let fail = false
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod
      ) => {
        if (method === RpcMethod.ProvidersList) {
          return {
            providers: [{ ...mockOllamaProvider.config, hasApiKey: false }]
          }
        }
        if (fail) {
          throw createAppError("down", { kind: "provider", retryable: true })
        }
        return {
          models: [],
          failures: [
            {
              providerId: "ollama",
              providerName: "Ollama",
              code: "model_list_unsupported"
            }
          ]
        }
      }) as never)
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })
      await waitFor(() => {
        expect(result.current.unavailableProviders[0]?.code).toBe(
          "model_list_unsupported"
        )
      })
      fail = true
      await act(async () => {
        await result.current.refreshProvider("ollama")
      })
      await waitFor(() => {
        expect(result.current.unavailableProviders).toEqual([
          {
            providerId: "ollama",
            providerName: "Ollama",
            code: "request_failed"
          }
        ])
      })
    })

    it("should handle empty models list", async () => {
      mockRpc({
        models: [],
        failures: []
      })

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.models).toEqual([])
      expect(result.current.status).toBe("empty")
    })

    it("is not ready when the catalog holds only embedding models", async () => {
      mockRpc({
        models: [
          {
            ...mockModelList[0],
            name: "nomic-embed-text:latest",
            providerId: ProviderId.OLLAMA
          }
        ],
        failures: []
      })

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.status).toBe("empty")
      expect(result.current.hasAnyModel).toBe(true)
    })

    it("re-discovers only the provider whose configuration changed", async () => {
      let providers: Record<string, unknown>[] = [
        { ...mockOllamaProvider.config, hasApiKey: false },
        {
          id: "custom:openai:router",
          type: "openai",
          enabled: true,
          name: "Router",
          baseUrl: "https://router.example/v1",
          customModels: ["a"],
          hasApiKey: true
        }
      ]
      const listModelsFor: string[] = []
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod,
        request: { providerId?: string }
      ) => {
        if (method === RpcMethod.ProvidersList) return { providers }
        listModelsFor.push(String(request.providerId))
        return { models: [], failures: [] }
      }) as never)

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const { rerender } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper(queryClient)
      })

      await waitFor(() => {
        expect(listModelsFor).toEqual(["ollama", "custom:openai:router"])
      })

      // The router gains a declared model id; Ollama's configuration is
      // untouched, so its key still matches and it must answer from cache.
      // A fresh array: mutating the one react-query already holds would make
      // the "new" data deep-equal to the old and change nothing.
      providers = [providers[0], { ...providers[1], customModels: ["a", "b"] }]
      await queryClient.invalidateQueries({
        queryKey: queryKeys.model.providerConfigs()
      })
      rerender()

      await waitFor(() => {
        expect(listModelsFor).toEqual([
          "ollama",
          "custom:openai:router",
          "custom:openai:router"
        ])
      })
    })

    it("should handle fetch errors", async () => {
      vi.mocked(extensionRpcClient.call).mockRejectedValueOnce(
        new Error("API Error")
      )

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.status).toBe("error")
    })

    describe("in a workspace with its own model", () => {
      const openWorkspace = (providerId: string, modelId: string) =>
        useWorkspaceStore.setState({
          active: "work",
          staleModelFor: "",
          catalog: {
            ...emptyCatalog(),
            active: "work",
            items: [
              {
                id: "work",
                name: "Work",
                instructions: "",
                model: { providerId, modelId },
                knowledgeSetId: "default",
                localOnly: false,
                disabledTools: [],
                disabledConnectors: [],
                pages: []
              }
            ]
          }
        })
      const settled = async () => {
        const { result } = renderHook(() => useProviderModels(), {
          wrapper: createWrapper()
        })
        await waitFor(() => expect(result.current.models).toHaveLength(2))
        return result.current.selectedModelRef
      }
      afterEach(() =>
        useWorkspaceStore.setState({
          active: "",
          staleModelFor: "",
          catalog: emptyCatalog()
        })
      )

      it("uses that model while its provider offers it", async () => {
        openWorkspace("ollama", "mistral:latest")
        expect(await settled()).toEqual({
          providerId: "ollama",
          modelId: "mistral:latest"
        })
        expect(useWorkspaceStore.getState().staleModelFor).toBe("")
      })

      it("falls back and marks the workspace once the provider is gone", async () => {
        openWorkspace("removed", "mistral:latest")
        expect(await settled()).not.toEqual(
          expect.objectContaining({ providerId: "removed" })
        )
        expect(useWorkspaceStore.getState().staleModelFor).toBe("work")
      })
    })

    it("marks legacy selected model as a conflict when multiple providers expose it", async () => {
      stored.set(SETTINGS.SELECTED_MODEL.key, "shared-model")
      const providers = [
        {
          id: "ollama",
          type: "ollama",
          enabled: true,
          baseUrl: "http://localhost:11434",
          name: "Ollama"
        },
        {
          id: "lm studio",
          type: "openai",
          enabled: true,
          baseUrl: "http://localhost:1234",
          name: "LM Studio"
        }
      ] as any[]
      const providerById = new Map(
        providers.map((config) => [
          config.id,
          {
            ...mockOllamaProvider,
            id: config.id,
            config,
            getModels: vi.fn().mockResolvedValue([
              {
                name: "shared-model",
                model: "shared-model",
                size: 0,
                details: { family: "llama" }
              }
            ])
          }
        ])
      )

      mockRpc({
        models: [...providerById.values()].flatMap((provider) =>
          provider.config.id === "ollama"
            ? [
                {
                  name: "shared-model",
                  model: "shared-model",
                  size: 0,
                  providerId: "ollama",
                  details: { family: "llama" }
                }
              ]
            : [
                {
                  name: "shared-model",
                  model: "shared-model",
                  size: 0,
                  providerId: "lm studio",
                  details: { family: "llama" }
                }
              ]
        ),
        failures: []
      })
      storedProviders.current = providers
      vi.mocked(useSetting).mockImplementation(((descriptor: {
        key: string
        defaultValue: unknown
      }) => {
        if (descriptor.key === "provider-selected-model") {
          return ["shared-model", vi.fn(), { isLoading: false }]
        }
        return [descriptor.defaultValue, vi.fn(), { isLoading: false }]
      }) as never)

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.models).toHaveLength(2)
      })
      await waitFor(() => {
        expect(stored.get(SETTINGS.SELECTION_CONFLICT_MODEL.key)).toBe(
          "shared-model"
        )
      })

      expect(stored.has(SETTINGS.SELECTED_MODEL_REF.key)).toBe(false)
    })

    describe("a first run with nothing chosen yet", () => {
      const savedRefs = () =>
        vi
          .mocked(writeSetting)
          .mock.calls.filter(
            ([setting]) => setting.key === SETTINGS.SELECTED_MODEL_REF.key
          )
          .map(([, value]) => value)

      const openComponents = async (count: number) => {
        const wrapper = createWrapper()
        const hooks = Array.from({ length: count }, () =>
          renderHook(() => useProviderModels(), { wrapper })
        )
        for (const { result } of hooks)
          await waitFor(() =>
            expect(result.current.models.length).toBeGreaterThan(0)
          )
        await act(async () => {})
      }

      beforeEach(() =>
        mockRpc({
          models: mockModelList.map((model) => ({
            ...model,
            providerId: "ollama"
          })),
          failures: []
        })
      )

      it("saves the starting model once, however many components are open", async () => {
        await openComponents(6)
        await waitFor(() => expect(savedRefs()).toHaveLength(1))
        expect(vi.mocked(writeSetting)).toHaveBeenCalledTimes(2)
      })

      it("keeps a model saved while the components were still loading", async () => {
        const chosen = { providerId: "ollama", modelId: "chosen-elsewhere" }
        stored.set(SETTINGS.SELECTED_MODEL_REF.key, chosen)
        stored.set(SETTINGS.SELECTED_MODEL.key, chosen.modelId)
        await openComponents(2)
        expect(savedRefs()).toEqual([])
        expect(stored.get(SETTINGS.SELECTED_MODEL_REF.key)).toEqual(chosen)
      })
    })
  })

  describe("deleteModel", () => {
    it("deletes through the models.delete RPC, not a page-side fetch", async () => {
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod
      ) =>
        method === RpcMethod.ModelsDelete
          ? { deleted: true }
          : { providers: [] }) as never)

      await result.current.deleteModel("llama3:latest")

      expect(extensionRpcClient.call).toHaveBeenCalledWith(
        RpcMethod.ModelsDelete,
        expect.objectContaining({ model: "llama3:latest" })
      )
      expect(fetch).not.toHaveBeenCalledWith(
        expect.stringContaining("/api/delete"),
        expect.anything()
      )
    })

    it("reports an unsupported provider instead of sending a request", async () => {
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod
      ) =>
        method === RpcMethod.ModelsDelete
          ? { deleted: false }
          : { providers: [] }) as never)

      await expect(result.current.deleteModel("m")).rejects.toThrow(
        /not supported/
      )
    })
  })

  describe("fetchProviderVersion", () => {
    it("should fetch version successfully", async () => {
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.version).toBe("0.1.23")
      })
    })

    it("should handle version fetch errors", async () => {
      vi.mocked(fetch).mockImplementation(async (url) => {
        if (url.toString().includes("/api/version")) {
          return { ok: false } as Response
        }
        return { ok: true, json: async () => ({}) } as Response
      })

      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })

      await waitFor(() => {
        expect(result.current.versionError).toBeTruthy()
      })
    })
  })

  describe("refresh", () => {
    it("sends three cloud toggles without waiting for a slow catalog refresh", async () => {
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })
      await waitFor(() => expect(result.current.status).toBe("ready"))
      let finishRefresh!: (value: unknown) => void
      const pendingRefresh = new Promise((resolve) => {
        finishRefresh = resolve
      })
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod
      ) => {
        if (method === RpcMethod.ProvidersToggleCloudModels)
          return { enabled: true }
        return pendingRefresh
      }) as never)
      const requests: Promise<void>[] = []
      await act(async () => {
        requests.push(result.current.toggleCloudModels())
      })
      await waitFor(() => expect(result.current.isLoading).toBe(true))
      await act(async () => {
        requests.push(
          result.current.toggleCloudModels(),
          result.current.toggleCloudModels()
        )
      })
      expect(
        vi
          .mocked(extensionRpcClient.call)
          .mock.calls.filter(
            ([method]) => method === RpcMethod.ProvidersToggleCloudModels
          )
      ).toHaveLength(3)
      await act(async () => {
        finishRefresh({ models: [{ name: "latest-model" }], failures: [] })
        await Promise.all(requests)
      })
      await waitFor(() =>
        expect(result.current.models[0].name).toBe("latest-model")
      )
    })

    it("exposes a failed cloud refresh through catalog health and supports retry", async () => {
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper()
      })
      await waitFor(() => expect(result.current.status).toBe("ready"))
      vi.mocked(extensionRpcClient.call).mockImplementation((async (
        method: RpcMethod
      ) => {
        if (method === RpcMethod.ProvidersToggleCloudModels)
          return { enabled: true }
        throw createAppError("Ollama unavailable", {
          kind: "provider",
          retryable: true
        })
      }) as never)
      await act(async () => result.current.toggleCloudModels())
      await waitFor(() =>
        expect(result.current.unavailableProviders).toEqual([
          {
            providerId: "ollama",
            providerName: "Ollama",
            code: "request_failed"
          }
        ])
      )
      expect(result.current.status).toBe("error")
      mockRpc({ models: mockModelList, failures: [] })
      await act(async () => result.current.refreshProvider("ollama"))
      await waitFor(() => expect(result.current.status).toBe("ready"))
      expect(result.current.unavailableProviders).toEqual([])
    })

    it("submits a cloud toggle and refreshes only the active Ollama catalog", async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const remoteKey = queryKeys.model.providerModels("custom:openai:remote")
      const remoteCatalog = { models: [{ name: "remote-model" }], failures: [] }
      client.setQueryData(remoteKey, remoteCatalog)
      const previousConfigKey = [
        ...queryKeys.model.providerModels("ollama"),
        { ...mockOllamaProvider.config, baseUrl: "http://previous.test:11434" }
      ]
      const previousCatalog = {
        models: [{ name: "previous-model" }],
        failures: []
      }
      client.setQueryData(previousConfigKey, previousCatalog)
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper(client)
      })
      await waitFor(() => expect(result.current.status).toBe("ready"))
      const listCalls = vi
        .mocked(extensionRpcClient.call)
        .mock.calls.filter(
          ([method]) => method === RpcMethod.ProvidersListModels
        ).length
      mockRpc({ models: [{ name: "cloud-model" }], failures: [] })

      await act(async () => result.current.toggleCloudModels())

      expect(extensionRpcClient.call).toHaveBeenCalledWith(
        RpcMethod.ProvidersToggleCloudModels,
        {}
      )
      await waitFor(() =>
        expect(result.current.models[0].name).toBe("cloud-model")
      )
      expect(client.getQueryData(remoteKey)).toEqual(remoteCatalog)
      expect(client.getQueryData(previousConfigKey)).toEqual(previousCatalog)
      expect(
        vi
          .mocked(extensionRpcClient.call)
          .mock.calls.filter(
            ([method]) => method === RpcMethod.ProvidersListModels
          )
      ).toHaveLength(listCalls + 1)
    })

    it("should refetch models when refresh is called", async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false }
        }
      })
      const modelInfoKey = ["model", "info", "llama3:latest", "ollama"] as const
      queryClient.setQueryData(modelInfoKey, {
        capabilities: ["completion", "tools"]
      })
      const { result } = renderHook(() => useProviderModels(), {
        wrapper: createWrapper(queryClient)
      })

      await waitFor(() => {
        expect(result.current.status).toBe("ready")
      })

      mockRpc({
        models: [
          {
            name: "new-model",
            model: "new-model",
            size: 0,
            details: { family: "llama" }
          }
        ],
        failures: []
      })

      await result.current.refresh()

      await waitFor(() => {
        expect(result.current.models?.[0].name).toBe("new-model")
      })
      expect(queryClient.getQueryState(modelInfoKey)?.isInvalidated).toBe(true)
    })
  })
  it("drops cached model details when a provider is re-pointed", async () => {
    mockRpc({ models: [], failures: [] })
    let stored = [{ ...mockProviderConfig[0] }]
    storedProviders.current = stored
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const staleInfo = ["model", "info", "qwen3", "ollama"]
    queryClient.setQueryData(staleInfo, { capabilities: ["thinking"] })
    const invalidate = vi.spyOn(queryClient, "resetQueries")
    const infoInvalidated = () =>
      invalidate.mock.calls.some(
        ([filters]) =>
          JSON.stringify(filters?.queryKey) ===
          JSON.stringify(queryKeys.model.infoAll())
      )

    const { rerender } = renderHook(() => useProviderModels(), {
      wrapper: createWrapper(queryClient)
    })
    expect(infoInvalidated()).toBe(false)

    stored = [{ ...stored[0], name: "Renamed" }]
    storedProviders.current = stored
    rerender()
    expect(infoInvalidated()).toBe(false)

    stored = [{ ...stored[0], baseUrl: "http://other-host:11434" }]
    storedProviders.current = stored
    rerender()
    await waitFor(() => expect(infoInvalidated()).toBe(true))
    expect(queryClient.getQueryData(staleInfo)).toBeUndefined()
  })
})
