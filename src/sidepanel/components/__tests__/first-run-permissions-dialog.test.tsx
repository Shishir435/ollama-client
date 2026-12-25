import { RpcMethod } from "@ollama-client/contracts/rpc"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { FirstRunPermissionsDialog } from "../first-run-permissions-dialog"

const onboarding = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  selectProvider: vi.fn(),
  selectModel: vi.fn(),
  skip: vi.fn(),
  watch: vi.fn()
}))
vi.mock("@/lib/onboarding/state", () => ({
  getOnboardingState: onboarding.get,
  updateOnboardingState: onboarding.update,
  selectOnboardingProvider: onboarding.selectProvider,
  selectOnboardingModel: onboarding.selectModel,
  skipOnboarding: onboarding.skip,
  watchOnboardingState: onboarding.watch
}))

const providerStorage = vi.hoisted(() => ({ watch: vi.fn(), unwatch: vi.fn() }))
vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoSyncStorage: providerStorage
}))

const rpc = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: rpc
}))

const api = vi.hoisted(() => ({
  openOptionsInTab: vi.fn(),
  getURL: vi.fn((path: string) => `chrome-extension://test/${path}`)
}))
vi.mock("@/lib/browser-api", () => ({
  browser: { storage: chrome.storage },
  openOptionsInTab: api.openOptionsInTab,
  openExternalUrl: vi.fn(),
  runtime: { getURL: api.getURL }
}))

const selectedModel = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn()
}))
vi.mock("@/lib/providers/selected-model", () => ({
  readSelectedModelRef: selectedModel.read,
  saveSelectedModelRef: selectedModel.save
}))

const chat = vi.hoisted(() => ({
  createSession: vi.fn(),
  setCurrentSessionId: vi.fn(),
  queueChatSend: vi.fn()
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  useChatSessions: () => ({
    createSession: chat.createSession,
    setCurrentSessionId: chat.setCurrentSessionId
  })
}))
vi.mock("@/features/chat/stores/chat-input-store", () => ({
  usePendingChatSend: () => ({ queueChatSend: chat.queueChatSend })
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { current?: number; total?: number }) =>
      key === "onboarding.step"
        ? `${key}:${options?.current}/${options?.total}`
        : key
  })
}))

vi.mock("@/features/model/components/model-pull-inline", () => ({
  ModelPullInline: ({
    providerId = "ollama",
    onPulled
  }: {
    providerId?: string
    onPulled?: (model: string, providerId: string) => void
  }) => (
    <button
      type="button"
      data-provider={providerId}
      onClick={() => onPulled?.("llama3.2", providerId)}>
      inline-pull
    </button>
  )
}))

/** A promise the test settles by hand, to land a response at a chosen moment. */
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Run a fresh-start test against a machine with no Ollama answering. */
const ollamaDown = () => {
  const original = rpc.call.getMockImplementation()
  if (!original) throw new Error("Missing RPC fixture")
  let down = true
  rpc.call.mockImplementation(async (method, ...args) => {
    if (down && method === RpcMethod.ProvidersTestConnection) {
      down = false
      throw new Error("offline")
    }
    return original(method, ...args)
  })
}

const toast = vi.hoisted(() => vi.fn())
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast })
}))

beforeEach(() => {
  vi.clearAllMocks()
  onboarding.get.mockResolvedValue({ version: 2, stage: "privacy" })
  onboarding.update.mockImplementation(
    async ({ stage }: { stage: string }) => ({
      version: 2,
      stage
    })
  )
  onboarding.selectProvider.mockResolvedValue(undefined)
  onboarding.selectModel.mockResolvedValue(undefined)
  onboarding.skip.mockResolvedValue(undefined)
  onboarding.watch.mockReturnValue(() => {})
  selectedModel.read.mockResolvedValue(null)
  chat.createSession.mockResolvedValue("11111111-1111-4111-8111-111111111111")
  rpc.call.mockImplementation(async (method: RpcMethod) => {
    if (method === RpcMethod.ProvidersList) {
      return {
        providers: [
          {
            id: "ollama",
            type: "ollama",
            enabled: true,
            name: "Ollama",
            baseUrl: "http://localhost:11434",
            hasApiKey: false
          }
        ]
      }
    }
    if (method === RpcMethod.ProvidersTestConnection) {
      return {
        providerId: "ollama",
        reachable: true,
        modelCount: 1,
        latencyMs: 1
      }
    }
    return {
      models: [
        {
          name: "qwen3",
          model: "qwen3",
          modified_at: "",
          size: 0,
          digest: "",
          providerId: "ollama",
          details: {
            parent_model: "",
            format: "gguf",
            family: "qwen",
            families: ["qwen"],
            parameter_size: "",
            quantization_level: ""
          }
        }
      ],
      failures: []
    }
  })
})

describe("FirstRunPermissionsDialog", () => {
  it("asks a new profile where its AI should run, by name", async () => {
    ollamaDown()
    render(<FirstRunPermissionsDialog />)

    const title = await screen.findByText("onboarding.provider.choose_title")
    /** Not on "Skip for now", so Enter cannot dismiss setup by accident. */
    await waitFor(() => expect(document.activeElement).toBe(title))
    expect(screen.getByText("onboarding.step:1/4")).toBeTruthy()
    for (const name of [
      /^Ollama/,
      "OpenAI",
      "Anthropic (Claude)",
      "OpenRouter",
      "welcome.status.connection_failed.download"
    ])
      expect(screen.getByRole("button", { name })).toBeVisible()
  })

  it("waits for Ollama only briefly before it asks", async () => {
    const detection = deferred<unknown>()
    const original = rpc.call.getMockImplementation()!
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersTestConnection
        ? detection.promise
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)
    await screen.findByText("onboarding.provider.looking")
    expect(screen.queryByText("onboarding.provider.choose_title")).toBeNull()
    await screen.findByText(
      "onboarding.provider.choose_title",
      {},
      { timeout: 2_500 }
    )
  })

  it("connects by itself once a local server starts", async () => {
    let running = false
    const original = rpc.call.getMockImplementation()!
    rpc.call.mockImplementation(async (method, ...args) => {
      if (!running && method === RpcMethod.ProvidersTestConnection)
        throw { messageKey: "onboarding.provider.errors.unavailable" }
      return original(method, ...args)
    })
    render(<FirstRunPermissionsDialog />)
    const ollama = await screen.findByRole("button", { name: /^Ollama/ })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fireEvent.click(ollama)
      await screen.findByText("onboarding.provider.auto_connect")
      await act(() => vi.advanceTimersByTimeAsync(3_000))
      expect(
        screen.getByText("onboarding.provider.errors.unavailable")
      ).toBeVisible()
      running = true
      await act(() => vi.advanceTimersByTimeAsync(3_000))
    } finally {
      vi.useRealTimers()
    }
    await screen.findByText("onboarding.model.title")
  })

  it("goes from an API key to the model list, through the save it causes", async () => {
    ollamaDown()
    const original = rpc.call.getMockImplementation()!
    const openai = {
      id: "custom-openai",
      type: "openai",
      name: "OpenAI",
      enabled: true,
      baseUrl: "https://api.openai.com/v1",
      serviceProfile: "openai",
      hasApiKey: true
    }
    rpc.call.mockImplementation(async (method, ...args) => {
      if (method === RpcMethod.ProvidersUpsert) {
        saved = true
        return { provider: openai }
      }
      if (method === RpcMethod.ProvidersList && saved)
        return { providers: [openai] }
      if (method === RpcMethod.ProvidersTestConnection && saved && !notified) {
        /** The storage event of our own save lands while the test runs. */
        notified = true
        const [watch] = providerStorage.watch.mock.lastCall!
        await watch.llm_providers_config_v1()
      }
      if (method === RpcMethod.ProvidersListModels && saved)
        return { models: [{ name: "gpt-6", providerId: "custom-openai" }] }
      return original(method, ...args)
    })
    let saved = false
    let notified = false
    render(<FirstRunPermissionsDialog />)
    fireEvent.click(await screen.findByRole("button", { name: "OpenAI" }))
    const key = await screen.findByLabelText(
      "settings.providers.add.api_key_required_label"
    )
    fireEvent.change(key, { target: { value: "sk-test" } })
    fireEvent.click(
      screen.getByRole("button", { name: "settings.providers.add.connect" })
    )
    await screen.findByText("onboarding.model.title")
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "onboarding.model.use" })
      ).toBeEnabled()
    )
    expect(notified).toBe(true)
  })

  it("hands focus to the composer when Escape closes it", async () => {
    const composer = document.createElement("textarea")
    composer.id = "chat-input-textarea"
    document.body.append(composer)
    try {
      render(<FirstRunPermissionsDialog />)
      const dialog = await screen.findByRole("dialog")
      fireEvent.keyDown(dialog, { key: "Escape" })
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      await waitFor(() => expect(document.activeElement).toBe(composer))
    } finally {
      composer.remove()
    }
  })

  it.each([
    [
      "http://192.168.1.8:11434",
      "onboarding.provider.local_network",
      "onboarding.provider.local_network_disclosure"
    ],
    [
      "https://ollama.example.com/api",
      "onboarding.provider.remote",
      "onboarding.provider.remote_disclosure"
    ],
    ["ftp://localhost:11434", "settings.providers.add.url_invalid", undefined]
  ])(
    "discloses the destination of an Ollama endpoint before contact: %s",
    async (baseUrl, label, disclosure) => {
      const original = rpc.call.getMockImplementation()
      if (!original) throw new Error("Missing RPC fixture")
      rpc.call.mockImplementation(async (method, ...args) =>
        method === RpcMethod.ProvidersList
          ? {
              providers: [
                { id: "ollama", type: "ollama", name: "Ollama", baseUrl }
              ]
            }
          : original(method, ...args)
      )
      render(<FirstRunPermissionsDialog />)
      await screen.findByRole("button", { name: new RegExp(label) })
      fireEvent.click(screen.getByText("Ollama"))
      await screen.findByText("onboarding.provider.connect_title")

      expect(rpc.call.mock.calls.map(([method]) => method)).toEqual([
        RpcMethod.ProvidersList
      ])
      expect(
        screen.queryByRole("button", { name: "onboarding.auto.start" })
      ).toBeNull()
      const test = screen.getByRole("button", {
        name: "settings.providers.test"
      })
      if (!disclosure) {
        expect(test).toBeDisabled()
        return
      }
      expect(screen.getByText(disclosure)).toBeInTheDocument()
      expect(
        screen.getByText(new RegExp(new URL(baseUrl).host))
      ).toBeInTheDocument()
      fireEvent.click(test)
      await screen.findByText("onboarding.model.title")
      expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersTestConnection, {
        target: "stored",
        expectedEndpoint: baseUrl,
        providerId: "ollama"
      })
    }
  )

  it("allows browser built-in setup without an HTTP address", async () => {
    const original = rpc.call.getMockImplementation()!
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersList
        ? {
            providers: [
              {
                id: "browser-built-in",
                type: "browser",
                name: "Browser built-in",
                enabled: true
              }
            ]
          }
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)
    fireEvent.click(await screen.findByText("Browser built-in"))
    await screen.findByText("onboarding.model.title")
    expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersTestConnection, {
      target: "stored",
      providerId: "browser-built-in",
      expectedEndpoint: "browser"
    })
  })

  it("refreshes a repaired endpoint without automatically testing the new host", async () => {
    let baseUrl = "ftp://invalid.test"
    const original = rpc.call.getMockImplementation()!
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersList
        ? {
            providers: [
              {
                id: "ollama",
                type: "ollama",
                name: "Ollama",
                baseUrl,
                enabled: true
              }
            ]
          }
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)
    fireEvent.click(await screen.findByText("Ollama"))
    const test = await screen.findByRole("button", {
      name: "settings.providers.test"
    })
    expect(test).toBeDisabled()
    baseUrl = "https://repaired.example"
    const [watch] = providerStorage.watch.mock.lastCall!
    await act(() => watch.llm_providers_config_v1())
    expect(test).toBeEnabled()
    expect(screen.getByText(/repaired.example/)).toBeVisible()
    expect(
      rpc.call.mock.calls.every(
        ([method]) => method === RpcMethod.ProvidersList
      )
    ).toBe(true)
  })

  it.each([RpcMethod.ProvidersTestConnection, RpcMethod.ProvidersListModels])(
    "discards a pending %s response if the endpoint changes",
    async (pendingMethod) => {
      const delayed = deferred<unknown>()
      const original = rpc.call.getMockImplementation()!
      let baseUrl = "https://first.example"
      rpc.call.mockImplementation(async (method, ...args) => {
        if (method === RpcMethod.ProvidersList)
          return {
            providers: [
              {
                id: "ollama",
                name: "Ollama",
                type: "ollama",
                baseUrl,
                enabled: true
              }
            ]
          }
        if (method === pendingMethod) return delayed.promise
        return original(method, ...args)
      })
      render(<FirstRunPermissionsDialog />)
      fireEvent.click(await screen.findByText("Ollama"))
      fireEvent.click(
        await screen.findByRole("button", { name: "settings.providers.test" })
      )
      await waitFor(() =>
        expect(rpc.call).toHaveBeenCalledWith(pendingMethod, expect.anything())
      )
      baseUrl = "https://second.example"
      const [watch] = providerStorage.watch.mock.lastCall!
      await act(() => watch.llm_providers_config_v1())
      await act(async () => delayed.resolve(await original(pendingMethod)))
      expect(onboarding.update).not.toHaveBeenCalledWith({
        stage: "model-choice"
      })
      expect(screen.getByText(/second.example/)).toBeVisible()
      expect(
        screen.getByRole("button", { name: "settings.providers.test" })
      ).toBeEnabled()
    }
  )

  it.each([
    ["provider-choice", RpcMethod.ProvidersList],
    ["privacy", RpcMethod.ProvidersListModels],
    ["model-choice", RpcMethod.ProvidersListModels]
  ] as const)(
    "ignores an obsolete initial response on %s",
    async (stage, method) => {
      onboarding.get.mockResolvedValue({
        version: 2,
        stage,
        providerId: stage === "model-choice" ? "ollama" : undefined
      })
      const old = deferred<unknown>()
      const original = rpc.call.getMockImplementation()!
      let changed = false
      rpc.call.mockImplementation(async (requested, ...args) => {
        if (!changed && requested === method) return old.promise
        if (changed && requested === RpcMethod.ProvidersList)
          return {
            providers: [
              {
                id: "ollama",
                name: "Replacement",
                type: "ollama",
                baseUrl: "https://replacement.example"
              }
            ]
          }
        return original(requested, ...args)
      })
      render(<FirstRunPermissionsDialog />)
      await waitFor(() => {
        expect(rpc.call).toHaveBeenCalledWith(method, expect.anything())
        expect(providerStorage.watch).toHaveBeenCalled()
      })
      changed = true
      const [watch] = providerStorage.watch.mock.lastCall!
      await act(() => watch.llm_providers_config_v1())
      await act(async () => old.resolve(await original(method)))

      if (stage === "provider-choice") {
        expect(screen.getByText("Replacement")).toBeVisible()
      } else if (stage === "privacy") {
        expect(screen.queryByText("onboarding.auto.start")).toBeNull()
      } else {
        expect(screen.queryByRole("option", { name: "qwen3" })).toBeNull()
      }
    }
  )

  it("stays hidden for completed onboarding", async () => {
    onboarding.get.mockResolvedValue({
      version: 2,
      stage: "complete",
      completedAt: 1
    })
    render(<FirstRunPermissionsDialog />)

    await waitFor(() => expect(onboarding.get).toHaveBeenCalled())
    expect(screen.queryByText("onboarding.provider.choose_title")).toBeNull()
    expect(rpc.call).not.toHaveBeenCalled()
  })

  it("selects a local provider and tests it without a second click", async () => {
    ollamaDown()
    render(<FirstRunPermissionsDialog />)
    await waitFor(() =>
      expect(screen.getByText("onboarding.provider.choose_title")).toBeTruthy()
    )

    fireEvent.click(await screen.findByText("Ollama"))

    await screen.findByText("onboarding.model.title")
    expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersTestConnection, {
      target: "stored",
      expectedEndpoint: "http://localhost:11434",
      providerId: "ollama"
    })
    expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersListModels, {
      expectedEndpoint: "http://localhost:11434",
      providerId: "ollama"
    })
    expect(screen.getByText("onboarding.step:3/4")).toBeTruthy()
    // The only model is preselected once the connection is verified.
    expect(
      screen.getByRole("button", { name: "onboarding.model.use" })
    ).not.toBeDisabled()
  })

  it("finishes in one click when a local Ollama already has models", async () => {
    render(<FirstRunPermissionsDialog />)

    const start = await screen.findByRole("button", {
      name: "onboarding.auto.start"
    })
    // One screen with one way through: nothing to count.
    expect(screen.queryByText(/onboarding\.step/)).toBeNull()
    fireEvent.click(start)

    await waitFor(() => expect(chat.queueChatSend).toHaveBeenCalledOnce())
    expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersSetEnabled, {
      providerId: "ollama",
      enabled: true
    })
    expect(onboarding.selectModel).toHaveBeenCalledWith({
      providerId: "ollama",
      modelId: "qwen3"
    })
    expect(chat.createSession).toHaveBeenCalledOnce()
    // One gesture: no provider choice, connection or model steps were shown.
    expect(screen.queryByText("onboarding.step:1/1")).toBeNull()
    expect(screen.queryByText(/onboarding\.step/)).toBeNull()
    expect(screen.queryByText("onboarding.provider.choose_title")).toBeNull()
  })

  it("leaves the shortcut for the full flow with its four steps", async () => {
    render(<FirstRunPermissionsDialog />)

    fireEvent.click(
      await screen.findByRole("button", {
        name: "onboarding.auto.choose_other"
      })
    )

    await screen.findByText("onboarding.provider.choose_title")
    expect(screen.getByText("onboarding.step:1/4")).toBeTruthy()
    expect(onboarding.update).toHaveBeenCalledWith({ stage: "provider-choice" })
  })

  it("does not offer the shortcut when Ollama is running without models", async () => {
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersListModels
        ? { models: [], failures: [] }
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)

    await screen.findByText("onboarding.provider.choose_title")
    await waitFor(() =>
      expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersListModels, {
        expectedEndpoint: "http://localhost:11434",
        providerId: "ollama"
      })
    )
    expect(screen.queryByText("onboarding.auto.start")).toBeNull()
  })

  it("says so and offers Retry when setup cannot load", async () => {
    let failing = true
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    rpc.call.mockImplementation(async (method, ...args) => {
      if (failing && method === RpcMethod.ProvidersList) {
        throw new Error("worker asleep")
      }
      return original(method, ...args)
    })
    render(<FirstRunPermissionsDialog />)

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("onboarding.load_error.message")

    failing = false
    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    await screen.findByRole("button", { name: "onboarding.auto.start" })
  })

  it("pulls a model inline when Ollama is connected with none", async () => {
    onboarding.get.mockResolvedValue({
      version: 2,
      stage: "model-choice",
      providerId: "ollama"
    })
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    let installed = false
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersListModels && !installed
        ? { models: [], failures: [] }
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)
    await screen.findByText("onboarding.model.none_unverified")
    fireEvent.click(
      screen.getByRole("button", { name: "onboarding.model.refresh" })
    )
    await screen.findByText("onboarding.outcome.no_models_pull")

    installed = true
    fireEvent.click(screen.getByRole("button", { name: "inline-pull" }))

    await screen.findByRole("option", { name: /qwen3/ })
  })

  it("pulls to, and re-lists, the custom Ollama server the user chose", async () => {
    onboarding.get.mockResolvedValue({
      version: 2,
      stage: "model-choice",
      providerId: "lan-ollama"
    })
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    let installed = false
    rpc.call.mockImplementation(async (method, ...args) => {
      if (method === RpcMethod.ProvidersList) {
        return {
          providers: [
            {
              id: "ollama",
              type: "ollama",
              enabled: true,
              name: "Ollama",
              baseUrl: "http://localhost:11434",
              hasApiKey: false
            },
            {
              id: "lan-ollama",
              type: "ollama",
              enabled: true,
              name: "LAN Ollama",
              baseUrl: "http://192.168.1.5:11434",
              hasApiKey: false
            }
          ]
        }
      }
      if (method === RpcMethod.ProvidersListModels) {
        return installed
          ? {
              models: [
                {
                  name: "llama3.2",
                  model: "llama3.2",
                  providerId: "lan-ollama"
                }
              ],
              failures: []
            }
          : { models: [], failures: [] }
      }
      return original(method, ...args)
    })
    render(<FirstRunPermissionsDialog />)
    await screen.findByText("onboarding.model.none_unverified")
    fireEvent.click(
      screen.getByRole("button", { name: "onboarding.model.refresh" })
    )
    const pull = await screen.findByRole("button", { name: "inline-pull" })
    expect(pull).toHaveAttribute("data-provider", "lan-ollama")

    installed = true
    rpc.call.mockClear()
    fireEvent.click(pull)

    await screen.findByRole("option", { name: /llama3\.2/ })
    expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersListModels, {
      expectedEndpoint: "http://192.168.1.5:11434",
      providerId: "lan-ollama"
    })
    expect(rpc.call).not.toHaveBeenCalledWith(RpcMethod.ProvidersListModels, {
      expectedEndpoint: "http://localhost:11434",
      providerId: "ollama"
    })
  })

  it("ignores a detection that answers after the user chose a provider", async () => {
    const detection = deferred<unknown>()
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersTestConnection
        ? detection.promise
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)
    await waitFor(() =>
      expect(rpc.call).toHaveBeenCalledWith(
        RpcMethod.ProvidersTestConnection,
        expect.anything()
      )
    )

    await screen.findByText(
      "onboarding.provider.choose_title",
      {},
      { timeout: 2_500 }
    )
    fireEvent.click(screen.getByRole("button", { name: /^Ollama/ }))
    await screen.findByText("onboarding.provider.connect_title")
    detection.resolve({
      providerId: "ollama",
      reachable: true,
      modelCount: 1,
      latencyMs: 1
    })
    await detection.promise
    /** The step the user is on goes ahead; the one-click screen stays away. */
    await screen.findByText("onboarding.model.title")
    expect(screen.queryByText("onboarding.auto.start")).toBeNull()
  })

  it("does not reopen after a dismiss when the pending load then fails", async () => {
    const providers = deferred<unknown>()
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    rpc.call.mockImplementation(async (method, ...args) =>
      method === RpcMethod.ProvidersList
        ? providers.promise
        : original(method, ...args)
    )
    render(<FirstRunPermissionsDialog />)
    const dialog = await screen.findByRole("dialog")

    fireEvent.keyDown(dialog, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    providers.reject(new Error("worker asleep"))
    await providers.promise.catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByText("onboarding.load_error.message")).toBeNull()
  })

  it("keeps setup dismissible and warns if the dismissal could not be saved", async () => {
    onboarding.skip.mockRejectedValueOnce(new Error("storage unavailable"))
    render(<FirstRunPermissionsDialog />)
    fireEvent.click(await screen.findByText("onboarding.provider.skip"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(toast).toHaveBeenCalledWith({
      variant: "destructive",
      title: "onboarding.save_error"
    })
  })

  it("records explicit skip without treating dialog close as completion", async () => {
    render(<FirstRunPermissionsDialog />)
    fireEvent.click(await screen.findByText("onboarding.provider.skip"))
    expect(onboarding.skip).toHaveBeenCalledOnce()
  })

  it("remembers a plain close like a skip so it does not return on every open", async () => {
    render(<FirstRunPermissionsDialog />)
    const dialog = await screen.findByRole("dialog")

    fireEvent.keyDown(dialog, { key: "Escape" })

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(onboarding.skip).toHaveBeenCalledOnce()
  })

  it("creates a chat and prefills the onboarding prompt", async () => {
    onboarding.get.mockResolvedValue({
      version: 2,
      stage: "test-chat",
      providerId: "ollama",
      modelRef: { providerId: "ollama", modelId: "qwen3" }
    })
    render(<FirstRunPermissionsDialog />)

    fireEvent.click(await screen.findByText("onboarding.test_chat.open_chat"))

    await waitFor(() => expect(chat.createSession).toHaveBeenCalledOnce())
    expect(onboarding.update).toHaveBeenCalledWith({
      testSessionId: "11111111-1111-4111-8111-111111111111"
    })
    expect(chat.queueChatSend).toHaveBeenCalledWith(
      "onboarding.test_chat.prompt"
    )
  })

  it("resumes the existing onboarding chat without creating a duplicate", async () => {
    const testSessionId = "22222222-2222-4222-8222-222222222222"
    onboarding.get.mockResolvedValue({
      version: 2,
      stage: "test-chat",
      providerId: "ollama",
      modelRef: { providerId: "ollama", modelId: "qwen3" },
      testSessionId
    })
    render(<FirstRunPermissionsDialog />)

    fireEvent.click(await screen.findByText("onboarding.test_chat.open_chat"))

    expect(chat.setCurrentSessionId).toHaveBeenCalledWith(testSessionId)
    expect(chat.createSession).not.toHaveBeenCalled()
    expect(chat.queueChatSend).toHaveBeenCalledWith(
      "onboarding.test_chat.prompt"
    )
  })
})

vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select
      aria-label="model"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}>
      <option value="">Choose a model</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => (
    <option value={value}>{children}</option>
  )
}))

const resumeModels = (providerId = "ollama") =>
  onboarding.get.mockResolvedValue({
    version: 2,
    stage: "model-choice",
    providerId,
    modelRef: { providerId, modelId: "qwen3" }
  })

it("enables the chosen provider before committing its model", async () => {
  resumeModels()
  render(<FirstRunPermissionsDialog />)
  const use = await screen.findByRole("button", {
    name: "onboarding.model.use_unverified"
  })
  await waitFor(() => expect(use).not.toBeDisabled())
  fireEvent.click(use)
  await waitFor(() =>
    expect(onboarding.selectModel).toHaveBeenCalledWith({
      providerId: "ollama",
      modelId: "qwen3"
    })
  )
  expect(rpc.call).toHaveBeenCalledWith(RpcMethod.ProvidersSetEnabled, {
    providerId: "ollama",
    enabled: true
  })
})
it("refreshes an empty model screen without a back-navigation detour", async () => {
  resumeModels()
  const original = rpc.call.getMockImplementation()
  if (!original) throw new Error("Missing RPC fixture")
  let available = false
  rpc.call.mockImplementation(async (method, ...args) =>
    method === RpcMethod.ProvidersListModels && !available
      ? { models: [], failures: [] }
      : original(method, ...args)
  )
  render(<FirstRunPermissionsDialog />)
  await screen.findByText("onboarding.model.none_unverified")
  expect(
    screen.getByRole("button", { name: "onboarding.model.use_unverified" })
  ).toBeDisabled()
  fireEvent.click(
    screen.getByRole("button", { name: "onboarding.provider.open_setup" })
  )
  expect(api.openOptionsInTab).toHaveBeenCalled()
  available = true
  fireEvent.click(
    screen.getByRole("button", { name: "onboarding.model.refresh" })
  )
  await screen.findByRole("option", { name: /qwen3/ })
})
it("does not present a catalog-less stored test as verified", async () => {
  resumeModels()
  const original = rpc.call.getMockImplementation()
  if (!original) throw new Error("Missing RPC fixture")
  rpc.call.mockImplementation(async (method, ...args) =>
    method === RpcMethod.ProvidersTestConnection
      ? { reachable: false, modelListSupported: false }
      : original(method, ...args)
  )
  render(<FirstRunPermissionsDialog />)
  fireEvent.click(
    await screen.findByRole("button", { name: "onboarding.model.refresh" })
  )
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "onboarding.model.use_unverified" })
    ).not.toBeDisabled()
  )
  expect(screen.getByText("onboarding.provider.unverified")).toBeInTheDocument()
  expect(
    screen.queryByRole("button", { name: "onboarding.model.use" })
  ).toBeNull()
})
it("drops an old model when the user changes providers", async () => {
  resumeModels()
  const original = rpc.call.getMockImplementation()
  if (!original) throw new Error("Missing RPC fixture")
  rpc.call.mockImplementation(async (method, ...args) =>
    method === RpcMethod.ProvidersList
      ? {
          providers: [
            {
              id: "ollama",
              name: "Ollama",
              type: "ollama",
              enabled: true,
              baseUrl: "http://localhost:11434"
            },
            {
              id: "lm-studio",
              name: "LM Studio",
              type: "openai-compatible",
              baseUrl: "https://models.example.com/v1",
              enabled: false
            }
          ]
        }
      : method === RpcMethod.ProvidersListModels &&
          args[0]?.providerId === "lm-studio"
        ? { models: [], failures: [] }
        : original(method, ...args)
  )
  render(<FirstRunPermissionsDialog />)
  await screen.findByRole("option", { name: /qwen3/ })
  fireEvent.click(screen.getByRole("button", { name: "common.actions.back" }))
  await screen.findByText("onboarding.provider.connect_title")
  fireEvent.click(screen.getByRole("button", { name: "common.actions.back" }))
  fireEvent.click(await screen.findByText("LM Studio"))
  fireEvent.click(
    await screen.findByRole("button", { name: "settings.providers.test" })
  )
  await screen.findByText("onboarding.outcome.no_models_add_ids")
  expect(
    screen.getByRole("button", { name: "onboarding.model.use" })
  ).toBeDisabled()
  expect(onboarding.selectModel).not.toHaveBeenCalled()
})

it("hides MiniLM and other embedding models from the onboarding chat picker", async () => {
  resumeModels()
  const original = rpc.call.getMockImplementation()
  if (!original) throw new Error("Missing RPC fixture")
  rpc.call.mockImplementation(async (method, ...args) =>
    method === RpcMethod.ProvidersListModels
      ? {
          models: [
            { name: "all-minilm:latest", providerId: "ollama" },
            { name: "nomic-embed-text:latest", providerId: "ollama" },
            { name: "bge-m3:latest", providerId: "ollama" },
            {
              name: "opaque-vector-model",
              providerId: "ollama",
              capabilityHints: { modelType: "embedding" }
            },
            { name: "gemma4:2b-mlx", providerId: "ollama" }
          ],
          failures: []
        }
      : original(method, ...args)
  )
  render(<FirstRunPermissionsDialog />)
  await screen.findByRole("option", { name: /gemma4:2b-mlx/ })
  for (const name of ["all-minilm", "nomic-embed", "bge-m3", "opaque-vector"])
    expect(screen.queryByRole("option", { name: new RegExp(name) })).toBeNull()
  expect(
    screen.getByRole("button", { name: "onboarding.model.use_unverified" })
  ).toBeDisabled()
})

it.each([RpcMethod.ProvidersTestConnection, RpcMethod.ProvidersListModels])(
  "invalidates stale choices when refresh fails at %s",
  async (failedMethod) => {
    resumeModels()
    render(<FirstRunPermissionsDialog />)
    await screen.findByRole("option", { name: /qwen3/ })
    const original = rpc.call.getMockImplementation()
    if (!original) throw new Error("Missing RPC fixture")
    rpc.call.mockImplementation(async (method, ...args) => {
      if (method === failedMethod) throw new Error("offline")
      return original(method, ...args)
    })
    fireEvent.click(
      screen.getByRole("button", { name: "onboarding.model.refresh" })
    )
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: /qwen3/ })).toBeNull()
    )
    expect(
      screen.queryByRole("button", { name: "onboarding.model.use" })
    ).toBeNull()
  }
)

it("shows the class-specific failure and the Ollama origins command", async () => {
  onboarding.get.mockResolvedValue({
    version: 2,
    stage: "provider-connection",
    providerId: "ollama"
  })
  const original = rpc.call.getMockImplementation()
  if (!original) throw new Error("Missing RPC fixture")
  rpc.call.mockImplementation(async (method, ...args) => {
    if (method === RpcMethod.ProvidersTestConnection) {
      throw Object.assign(new Error("blocked"), {
        messageKey: "onboarding.provider.errors.cors",
        messageParams: { provider: "Ollama" },
        context: "OLC-RPC-PROVIDER-FAILED-1234ABCD"
      })
    }
    return original(method, ...args)
  })
  render(<FirstRunPermissionsDialog />)
  fireEvent.click(
    await screen.findByRole("button", { name: "settings.providers.test" })
  )

  const alert = await screen.findByRole("alert")
  expect(alert).toHaveTextContent("onboarding.provider.errors.cors")
  expect(alert).toHaveTextContent(
    'OLLAMA_ORIGINS="chrome-extension://*,moz-extension://*" ollama serve'
  )
  expect(alert).toHaveTextContent("onboarding.provider.origins.lead")
  expect(alert).not.toHaveTextContent("OLC-RPC-PROVIDER-FAILED-1234ABCD")
  expect(alert).not.toHaveTextContent("onboarding.provider.support_code")
  expect(alert).not.toHaveTextContent("onboarding.provider.origins.olc_hint")
  expect(
    screen.getAllByRole("button", { name: "chat.actions.copy" }).length
  ).toBeGreaterThan(0)
})

it("offers the Ollama download when the server never answers", async () => {
  onboarding.get.mockResolvedValue({
    version: 2,
    stage: "provider-connection",
    providerId: "ollama"
  })
  const original = rpc.call.getMockImplementation()!
  rpc.call.mockImplementation(async (method, ...args) => {
    if (method === RpcMethod.ProvidersTestConnection) {
      throw Object.assign(new Error("offline"), {
        messageKey: "onboarding.provider.errors.unavailable",
        context: "OLC-PROVIDER-UNREACHABLE-1"
      })
    }
    return original(method, ...args)
  })
  render(<FirstRunPermissionsDialog />)
  fireEvent.click(
    await screen.findByRole("button", { name: "settings.providers.test" })
  )

  const alert = await screen.findByRole("alert")
  expect(alert).toHaveTextContent("welcome.status.connection_failed.download")
  expect(alert).not.toHaveTextContent("OLC-PROVIDER-UNREACHABLE-1")
})

it("closes into an empty chat without sending when the test is skipped", async () => {
  onboarding.get.mockResolvedValue({
    version: 2,
    stage: "test-chat",
    providerId: "ollama",
    modelRef: { providerId: "ollama", modelId: "qwen3" }
  })
  render(<FirstRunPermissionsDialog />)
  fireEvent.click(await screen.findByText("onboarding.test_chat.skip"))

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(onboarding.skip).toHaveBeenCalledOnce()
  expect(chat.queueChatSend).not.toHaveBeenCalled()
})

it("starts the one-click path with the previously chosen model", async () => {
  const original = rpc.call.getMockImplementation()!
  const listed = (name: string, size: string) => ({
    name,
    model: name,
    modified_at: "",
    size: 0,
    digest: "",
    providerId: "ollama",
    details: { parameter_size: size }
  })
  rpc.call.mockImplementation(async (method, ...args) =>
    method === RpcMethod.ProvidersListModels
      ? {
          models: [
            listed("big", "70B"),
            listed("tiny", "1B"),
            listed("mine", "8B")
          ],
          failures: []
        }
      : original(method, ...args)
  )
  selectedModel.read.mockResolvedValue({
    providerId: "ollama",
    modelId: "mine"
  })
  render(<FirstRunPermissionsDialog />)
  fireEvent.click(
    await screen.findByRole("button", { name: "onboarding.auto.start" })
  )

  await waitFor(() =>
    expect(onboarding.selectModel).toHaveBeenCalledWith({
      providerId: "ollama",
      modelId: "mine"
    })
  )
})

it("starts the one-click path with the smallest useful model when none was chosen", async () => {
  const original = rpc.call.getMockImplementation()!
  const listed = (name: string, size: string) => ({
    name,
    model: name,
    modified_at: "",
    size: 0,
    digest: "",
    providerId: "ollama",
    details: { parameter_size: size }
  })
  rpc.call.mockImplementation(async (method, ...args) =>
    method === RpcMethod.ProvidersListModels
      ? {
          models: [
            listed("big", "70B"),
            listed("small", "4B"),
            listed("tiny", "1B")
          ],
          failures: []
        }
      : original(method, ...args)
  )
  render(<FirstRunPermissionsDialog />)
  fireEvent.click(
    await screen.findByRole("button", { name: "onboarding.auto.start" })
  )

  await waitFor(() =>
    expect(onboarding.selectModel).toHaveBeenCalledWith({
      providerId: "ollama",
      modelId: "small"
    })
  )
})

it("starts with the model already in memory", async () => {
  const original = rpc.call.getMockImplementation()!
  rpc.call.mockImplementation(async (method, ...args) => {
    if (method === RpcMethod.ModelsListLoaded)
      return { models: [{ name: "loaded" }] }
    if (method !== RpcMethod.ProvidersListModels)
      return original(method, ...args)
    const { models } = await original(method, ...args)
    return {
      models: [models[0], { ...models[0], name: "loaded" }],
      failures: []
    }
  })
  render(<FirstRunPermissionsDialog />)
  await screen.findByText("onboarding.auto.title")
  /** Two models, so the same screen lets the user pick the other one. */
  expect(screen.getByLabelText("model")).toHaveValue("loaded")
  fireEvent.click(screen.getByRole("button", { name: "onboarding.auto.start" }))

  await waitFor(() =>
    expect(onboarding.selectModel).toHaveBeenCalledWith({
      providerId: "ollama",
      modelId: "loaded"
    })
  )
})

it("reopens at the provider choice when setup is resumed after a skip", async () => {
  onboarding.get.mockResolvedValue({ version: 2, stage: "complete" })
  render(<FirstRunPermissionsDialog />)
  await waitFor(() => expect(onboarding.watch).toHaveBeenCalled())
  expect(screen.queryByRole("dialog")).toBeNull()

  onboarding.get.mockResolvedValue({ version: 2, stage: "provider-choice" })
  const [onChange] = onboarding.watch.mock.lastCall!
  await act(async () => onChange())

  expect(
    await screen.findByText("onboarding.provider.choose_title")
  ).toBeTruthy()
})
