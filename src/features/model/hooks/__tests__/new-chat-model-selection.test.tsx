import { RpcMethod } from "@ollama-client/contracts/rpc"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { PropsWithChildren } from "react"
import { expect, it, vi } from "vitest"
import { prepareTurnSubmission } from "@/application/turns/prepare-turn-submission"
import { resolveTurnModel } from "@/features/chat/hooks/turn-preparation"
import { useChatConfig } from "@/features/chat/hooks/use-chat-config"
import { useStartNewChat } from "@/features/sessions/hooks/use-start-new-chat"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { ONBOARDING_STATE_SETTING } from "@/lib/onboarding/state"
import {
  getPlasmoStorageForKey,
  getPlasmoStoredValue,
  removePlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { SETTINGS } from "@/lib/storage/settings"
import { extensionRpcClient } from "@/protocol/extension-client"
import { useConnectionHealth } from "../use-connection-health"
import { useProviderModels } from "../use-provider-models"
import { useSelectedModelCapabilities } from "../use-selected-model-capabilities"

vi.mock("@/lib/repositories/chat-history", () => ({
  addSession: vi.fn()
}))

vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: { call: vi.fn() }
}))

vi.mock("../use-stored-provider-config", () => ({
  useStoredProviderConfig: () => undefined
}))

vi.mock("../use-embedding-status", () => ({
  useEmbeddingStatus: () => ({ loading: false, availability: "available" })
}))

vi.mock("../use-model-info", () => ({
  useModelInfo: () => ({ modelInfo: null, loading: false })
}))

vi.mock("../use-model-capability-overrides", () => ({
  useModelCapabilityOverrides: () => ({
    getOverride: () => undefined,
    getProbe: () => null
  })
}))

vi.mock("react-i18next", () => {
  const t = (key: string) => key
  return { useTranslation: () => ({ t }) }
})

const builtIn = {
  id: "lm studio",
  name: "LM Studio",
  type: "openai",
  baseUrl: "http://localhost:1234/v1",
  enabled: true
}

const custom = {
  id: "custom:openai:example",
  name: "Custom OpenAI",
  type: "openai",
  baseUrl: "https://models.example.test/v1",
  enabled: true
}

const modelId = "shared-model"
const customRef = { modelId, providerId: custom.id }
const refKey = SETTINGS.SELECTED_MODEL_REF.key
const onboardingKey = ONBOARDING_STATE_SETTING.key

it("retains the custom provider after deleting the last chat and starting a new one", async () => {
  const stored = new Map<string, unknown>([
    [SETTINGS.SELECTED_MODEL.key, modelId],
    [refKey, customRef],
    [onboardingKey, { version: 2, stage: "complete" }]
  ])
  const storage = getPlasmoStorageForKey(refKey)
  vi.mocked(getPlasmoStorageForKey).mockReturnValue(storage)
  type Watch = Parameters<typeof storage.watch>[0]
  const watches = new Set<Watch>()
  vi.mocked(storage.watch).mockImplementation((watch) => {
    watches.add(watch)
    return true
  })
  vi.mocked(storage.unwatch).mockImplementation((watch) =>
    watches.delete(watch)
  )
  vi.mocked(setPlasmoStoredValue).mockImplementation(async (key, value) => {
    stored.set(key, value)
    for (const watch of watches) watch[key]?.({ newValue: value }, "sync")
  })
  vi.mocked(removePlasmoStoredValue).mockImplementation(async (key) => {
    stored.delete(key)
    for (const watch of watches) watch[key]?.({}, "sync")
  })

  // A fresh empty-state observer can read the legacy string and cached local
  // catalog before its own provider-qualified selection and onboarding reads.
  let delayReads = false
  let releaseReads!: () => void
  const pending = new Promise<void>((resolve) => {
    releaseReads = resolve
  })
  vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
    if (delayReads && (key === refKey || key === onboardingKey)) await pending
    return stored.get(key) as never
  })
  let customModel = modelId
  vi.mocked(extensionRpcClient.call).mockImplementation((async (
    method: RpcMethod,
    input: { providerId?: string }
  ) => {
    if (method === RpcMethod.SessionsDelete) return
    if (method === RpcMethod.ProvidersList) {
      return { providers: [builtIn, custom] }
    }
    if (method === RpcMethod.ProvidersListModels) {
      const id = input.providerId === custom.id ? customModel : modelId
      return {
        models: [
          {
            name: id,
            model: id,
            providerId: input.providerId,
            capabilityHints: {
              modalities:
                input.providerId === custom.id ? ["text", "image"] : ["text"]
            }
          }
        ],
        failures: []
      }
    }
    throw new Error(`Unexpected RPC: ${method}`)
  }) as typeof extensionRpcClient.call)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  })
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  chatSessionStore.setState({ hydrated: true })
  const firstChat = await chatSessionStore.getState().createSession()
  const openComposer = () =>
    renderHook(
      () => ({
        startNewChat: useStartNewChat(),
        models: useProviderModels(),
        config: useChatConfig(),
        health: useConnectionHealth()
      }),
      { wrapper }
    )
  let composer = openComposer()
  await waitFor(() => {
    expect(composer.result.current.models.models).toHaveLength(2)
    expect(composer.result.current.config.selectedModelRef).toEqual(customRef)
  })

  await act(() => chatSessionStore.getState().deleteSession(firstChat))
  expect(chatSessionStore.getState().currentSessionId).toBeNull()
  expect(extensionRpcClient.call).toHaveBeenCalledWith(
    RpcMethod.SessionsDelete,
    {
      sessionId: firstChat
    }
  )

  /** With nobody left showing the selection, the next reader starts afresh. */
  composer.unmount()
  delayReads = true
  const emptyState = renderHook(
    () => ({
      models: useProviderModels(),
      config: useChatConfig(),
      capabilities: useSelectedModelCapabilities()
    }),
    { wrapper }
  )
  await waitFor(() => {
    expect(emptyState.result.current.models.models).toHaveLength(1)
    expect(emptyState.result.current.models.models[0].providerId).toBe(
      builtIn.id
    )
  })
  const whileLoading = emptyState.result.current

  composer = openComposer()
  await act(() => composer.result.current.startNewChat())
  const newChat = chatSessionStore.getState().currentSessionId
  if (!newChat) throw new Error("New chat was not created")
  expect(newChat).not.toBe(firstChat)

  delayReads = false
  await act(async () => releaseReads())
  await waitFor(() => {
    expect(emptyState.result.current.models.models).toHaveLength(2)
    expect(emptyState.result.current.models.selectedModelRef).toEqual(customRef)
    expect(emptyState.result.current.capabilities).toMatchObject({
      capabilities: { vision: true },
      isResolving: false,
      modelRef: customRef
    })
  })
  expect(stored.get(refKey)).toEqual(customRef)
  expect(whileLoading.models.selectedProviderKnown).toBe(false)
  expect(whileLoading.config.selectedModel).toBe("")
  expect(whileLoading.capabilities).toEqual({
    capabilities: null,
    isResolving: true,
    modelRef: null
  })
  expect(setPlasmoStoredValue).not.toHaveBeenCalledWith(
    refKey,
    expect.anything()
  )

  const prepareSend = () => {
    const config = composer.result.current.config
    const model = resolveTurnModel(
      undefined,
      config.selectedModelRef,
      config.selectedModel
    )
    return prepareTurnSubmission({
      ...config,
      id: "turn",
      sessionId: newChat,
      mode: "new",
      model,
      userMessage: { role: "user", content: "Hello" },
      userMessageId: 1,
      priorMessages: [],
      rawInput: "Hello",
      hasTabContext: false,
      contextText: "",
      tabDocuments: [],
      createdAt: Date.now()
    }).submission
  }
  expect(prepareSend()).toMatchObject({ model: modelId, providerId: custom.id })

  // If the custom endpoint drops this model, the same name on the built-in
  // endpoint does not satisfy the selection. The picker reports the problem.
  customModel = "replacement-model"
  await act(() => composer.result.current.models.refreshProvider(custom.id))
  await waitFor(() => {
    expect(composer.result.current.health.providerLabel).toBe(
      "model.provider_status.model_missing"
    )
  })
  expect(stored.get(refKey)).toEqual(customRef)
  expect(prepareSend()).toMatchObject({ model: modelId, providerId: custom.id })
})
