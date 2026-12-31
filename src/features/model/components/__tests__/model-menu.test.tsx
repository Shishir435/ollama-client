import { ProvidersListModelsResultSchema } from "@ollama-client/contracts/provider-rpc"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { type ReactNode, useContext } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatErrorReportAction } from "@/features/chat/components/chat-error-report-action"
import {
  ChatModelMenuContext,
  ChatModelMenuProvider
} from "@/features/chat/components/chat-model-menu-provider"
import {
  chatInputStore,
  useChatInput
} from "@/features/chat/stores/chat-input-store"
import {
  getPlasmoStorageForKey,
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { SETTINGS } from "@/lib/storage/settings"
import { ModelMenu } from "../model-menu"

const { openSettingsFocusMock } = vi.hoisted(() => ({
  openSettingsFocusMock: vi.fn(async () => undefined)
}))

vi.mock("@/features/settings/open-settings-focus", () => ({
  openSettingsFocus: openSettingsFocusMock
}))

const { useProviderModelsMock } = vi.hoisted(() => ({
  useProviderModelsMock: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    computeItemKey,
    itemContent
  }: {
    data: unknown[]
    computeItemKey: (index: number, item: unknown) => string
    itemContent: (index: number, item: unknown) => ReactNode
  }) => (
    <div data-testid="virtualized-models" data-count={data.length}>
      {data.slice(0, 6).map((item, index) => (
        <div key={computeItemKey(index, item)}>{itemContent(index, item)}</div>
      ))}
    </div>
  )
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: useProviderModelsMock
}))

vi.mock("@/features/model/hooks/use-provider-icons", () => ({
  useProviderIcons: () => ({})
}))

vi.mock("@/features/model/hooks/use-model-info", () => ({
  useModelInfo: () => ({ modelInfo: null })
}))

vi.mock("@/features/model/hooks/use-model-capability-overrides", () => ({
  useModelCapabilityOverrides: () => ({
    resolve: () => ({}),
    getOverride: () => null,
    getProbe: () => null,
    setOverride: vi.fn(),
    clearOverride: vi.fn()
  })
}))

vi.mock("@/features/model/hooks/use-model-capability-tags", () => ({
  modelTagsKey: (providerId: string, model: string) => `${providerId}:${model}`,
  useModelCapabilityTags: () => ({})
}))

vi.mock("../model-pull-inline", () => ({
  ModelPullInline: ({ onPulled }: { onPulled?: () => void }) => (
    <button type="button" onClick={() => onPulled?.()}>
      pull-entry
    </button>
  )
}))

vi.mock("../model-capabilities/capability-sheet", () => ({
  ModelCapabilitySheet: () => null
}))

const remoteModels = Array.from({ length: 455 }, (_, index) => ({
  name: index === 454 ? "trustedrouter/cheap" : `remote/model-${index}`,
  model: index === 454 ? "trustedrouter/cheap" : `remote/model-${index}`,
  size: 0,
  providerId: "custom:openai:remote",
  providerName: "Trusted Router",
  details: { family: "remote" }
}))

const mockCloudModelsStorage = (initial = false) => {
  let value = initial
  const key = SETTINGS.OLLAMA_CLOUD_MODELS.key
  const storage = getPlasmoStorageForKey(key)
  const watchers = new Set<Parameters<typeof storage.watch>[0]>()
  vi.mocked(getPlasmoStorageForKey).mockReturnValue(storage)
  vi.mocked(storage.watch).mockImplementation((callbacks) => {
    watchers.add(callbacks)
    return true
  })
  vi.mocked(storage.unwatch).mockImplementation((callbacks) => {
    watchers.delete(callbacks)
    return true
  })
  const write = (next: boolean) => {
    value = next
    for (const callbacks of watchers) {
      callbacks[key]?.({ newValue: next }, "sync")
    }
  }
  vi.mocked(getPlasmoStoredValue).mockImplementation(
    async <T,>(requestedKey: string) =>
      (requestedKey === key ? value : undefined) as T | undefined
  )
  vi.mocked(setPlasmoStoredValue).mockImplementation(
    async (requestedKey: string, next: unknown) => {
      if (requestedKey === key) write(next === true)
    }
  )
  return {
    read: () => value,
    write
  }
}

describe("ModelMenu", () => {
  beforeEach(() => {
    vi.mocked(getPlasmoStoredValue).mockResolvedValue(undefined)
    vi.mocked(setPlasmoStoredValue).mockResolvedValue(undefined)
    useProviderModelsMock.mockReturnValue({
      models: [
        ...remoteModels,
        {
          name: "gemma-local",
          model: "gemma-local",
          size: 0,
          providerId: "ollama",
          providerName: "Ollama",
          details: { family: "gemma" }
        }
      ],
      refresh: vi.fn(),
      refreshProvider: vi.fn(async () => undefined),
      toggleCloudModels: vi.fn(async () => undefined),
      refreshStale: vi.fn(async () => undefined),
      isLoading: false,
      selectedModel: "gemma-local",
      selectedModelRef: { providerId: "ollama", modelId: "gemma-local" },
      setSelectedModel: vi.fn(),
      selectionConflictModel: null,
      clearSelectionConflict: vi.fn(),
      unavailableProviders: [],
      unverifiedProviders: []
    })
  })

  it("opens at the selected provider when it is mounted open", async () => {
    const providerModels = useProviderModelsMock()
    render(<ModelMenu openOnMount tooltipTextContent="Change model" />)
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus())
    expect(screen.getAllByText("gemma-local")).not.toHaveLength(0)
    expect(screen.queryByText("remote/model-0")).not.toBeInTheDocument()
    expect(providerModels.refreshStale).toHaveBeenCalledOnce()
  })

  it("opens the composer picker from the context failure without selecting or retrying", async () => {
    const providerModels = useProviderModelsMock()
    useProviderModelsMock.mockReturnValue({
      ...providerModels,
      // There is no other model in the selected provider's catalog and no
      // known larger context window.
      models: providerModels.models.filter(
        (model: { providerId: string }) => model.providerId === "ollama"
      )
    })
    const retry = vi.fn()
    const send = vi.fn()
    const draft = "A separate, unsent draft"
    chatInputStore.getState().setInput(draft)
    const RecoveryChat = () => {
      const modelMenu = useContext(ChatModelMenuContext)
      const { input } = useChatInput()
      return (
        <form onSubmit={send}>
          <ChatErrorReportAction
            msg={{
              role: "assistant",
              content: "The request was too large.",
              error: {
                code: "OLC-CONTEXT-TOO-LARGE",
                messageKey: "chat.errors.request_context_limit"
              }
            }}
            onRetry={retry}
            showSupportTools={false}
          />
          <textarea aria-label="Draft" value={input} readOnly />
          <ModelMenu
            triggerRef={modelMenu?.triggerRef}
            tooltipTextContent="Change model"
          />
        </form>
      )
    }
    try {
      render(
        <ChatModelMenuProvider>
          <RecoveryChat />
        </ChatModelMenuProvider>
      )
      const recovery = screen.getByRole("button", {
        name: "settings.home.choose_model"
      })
      recovery.focus()
      fireEvent.click(recovery)

      const search = await screen.findByRole("combobox")
      await waitFor(() => expect(search).toHaveFocus())
      expect(
        screen.getByRole("button", { name: "common.actions.retry" })
      ).toBeInTheDocument()

      fireEvent.keyDown(search, { key: "Escape" })
      const trigger = screen.getByRole("button", {
        name: "Change model · gemma-local"
      })
      await waitFor(() => expect(trigger).toHaveFocus())
      expect(trigger).toHaveAttribute("aria-expanded", "false")
      expect(screen.getByRole("textbox", { name: "Draft" })).toHaveValue(draft)
      expect(providerModels.setSelectedModel).not.toHaveBeenCalled()
      expect(retry).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    } finally {
      act(() => chatInputStore.getState().setInput(""))
    }
  })

  it.each(["provider", "all"])(
    "reverses an already ascending catalog on the first click and restores it on the second in the %s view",
    async (view) => {
      const names = [
        "Alpha",
        "beta",
        "delta",
        "epsilon",
        "gamma",
        "theta",
        "xi",
        "zeta"
      ]
      const models = names.map((name) => ({
        name,
        model: name,
        providerId: "ollama",
        size: 0
      }))
      useProviderModelsMock.mockReturnValue({
        ...useProviderModelsMock(),
        models
      })
      render(<ModelMenu tooltipTextContent="Choose model" />)
      fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
      const search = await screen.findByRole("combobox")
      if (view === "all") {
        fireEvent.click(
          screen.getByRole("button", { name: "model.menu.models_label" })
        )
      }
      const sort = screen.getByRole("button", { name: "model.menu.sort_za" })
      const order = () =>
        screen
          .getAllByRole("option")
          .map((row) => row.querySelector("[title]")?.getAttribute("title"))
      const expectFirstHighlighted = () => {
        const first = screen.getAllByRole("option")[0]
        expect(first).toHaveAttribute("aria-selected", "true")
        expect(search).toHaveAttribute("aria-activedescendant", first.id)
      }
      expect(screen.getByTestId("virtualized-models")).toHaveAttribute(
        "data-count",
        "8"
      )
      expect(order()).toEqual(names.slice(0, 6))
      expect(sort).toHaveTextContent("A–Z")
      expect(sort.querySelector("svg")).toHaveClass("lucide-arrow-down-az")
      fireEvent.keyDown(search, { key: "ArrowDown" })
      expect(screen.getAllByRole("option")[1]).toHaveAttribute(
        "aria-selected",
        "true"
      )
      fireEvent.click(sort)
      expect(order()).toEqual([...names].reverse().slice(0, 6))
      expect(sort).toHaveAccessibleName("model.menu.sort_az")
      expect(sort).toHaveTextContent("Z–A")
      expect(sort.querySelector("svg")).toHaveClass("lucide-arrow-down-za")
      expectFirstHighlighted()
      fireEvent.click(sort)
      expect(order()).toEqual(names.slice(0, 6))
      expect(sort).toHaveAccessibleName("model.menu.sort_za")
      expect(sort).toHaveTextContent("A–Z")
      expectFirstHighlighted()
      expect(models.map((model) => model.name)).toEqual(names)
    }
  )

  it("sorts filtered names naturally and selects the highlighted row in descending order", async () => {
    // Match the RPC's lexical ascending order, including model10 before model2.
    const names = ["Alpha", "model10", "Model2", "zeta"]
    const models = names.map((name) => ({
      name,
      model: name,
      providerId: "ollama",
      size: 0
    }))
    const setSelectedModel = vi.fn()
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models,
      setSelectedModel
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    const search = await screen.findByRole("combobox")
    fireEvent.change(search, { target: { value: "model" } })
    const order = () =>
      screen
        .getAllByRole("option")
        .map((row) => row.querySelector("[title]")?.getAttribute("title"))
    expect(order()).toEqual(["Model2", "model10"])
    fireEvent.click(screen.getByRole("button", { name: "model.menu.sort_za" }))
    expect(order()).toEqual(["model10", "Model2"])
    fireEvent.click(screen.getByRole("button", { name: "model.menu.sort_az" }))
    expect(order()).toEqual(["Model2", "model10"])
    fireEvent.click(screen.getByRole("button", { name: "model.menu.sort_za" }))
    fireEvent.keyDown(search, { key: "ArrowDown" })
    const second = screen.getAllByRole("option")[1]
    expect(second).toHaveAttribute("aria-selected", "true")
    expect(search).toHaveAttribute("aria-activedescendant", second.id)
    fireEvent.keyDown(search, { key: "Enter" })
    await waitFor(() =>
      expect(setSelectedModel).toHaveBeenCalledWith("Model2", "ollama")
    )
    expect(models.map((model) => model.name)).toEqual(names)
  })

  it("lists no model its catalog types as embedding, unless it is the selected one", async () => {
    const row = (name: string, modelType?: string) => ({
      name,
      model: name,
      providerId: "ollama",
      size: 0,
      ...(modelType ? { capabilityHints: { modelType } } : {})
    })
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models: [
        row("chat-a"),
        row("vector-b", "embedding"),
        row("picked-c", "embedding")
      ],
      selectedModel: "picked-c",
      selectedModelRef: { providerId: "ollama", modelId: "picked-c" }
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    await screen.findByRole("combobox")
    const names = screen
      .getAllByRole("option")
      .map((option) => option.querySelector("[title]")?.getAttribute("title"))
    expect(names).toEqual(expect.arrayContaining(["chat-a", "picked-c"]))
    expect(names).not.toContain("vector-b")
  })

  it("hands over the provider with the model, as two can share a name", async () => {
    const onSelectModel = vi.fn()
    const row = (providerId: string) => ({
      name: "same",
      model: "same",
      size: 0,
      providerId,
      providerName: providerId,
      details: { family: "" }
    })
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models: [row("ollama"), row("lm-studio")]
    })
    render(
      <ModelMenu tooltipTextContent="Again" onSelectModel={onSelectModel} />
    )
    fireEvent.click(screen.getByRole("button", { name: /^Again/ }))
    fireEvent.click(
      await screen.findByRole("button", { name: "model.menu.models_label" })
    )
    const row2 = screen
      .getAllByRole("option")
      .find((option) => option.id.includes("lm-studio")) as HTMLElement
    fireEvent.click(row2.querySelector("button") ?? row2)
    await waitFor(() =>
      expect(onSelectModel).toHaveBeenCalledExactlyOnceWith({
        modelId: "same",
        providerId: "lm-studio"
      })
    )
  })

  it("breaks identical-name ties by provider consistently in both directions", async () => {
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models: ["custom:b", "custom:a"].map((providerId) => ({
        name: "model2",
        model: "model2",
        providerId,
        providerName: providerId,
        size: 0
      }))
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    fireEvent.click(
      await screen.findByRole("button", { name: "model.menu.models_label" })
    )
    expect(screen.getAllByRole("option")[0].id).toContain("custom:a:model2")
    fireEvent.click(screen.getByRole("button", { name: "model.menu.sort_za" }))
    expect(screen.getAllByRole("option")[0].id).toContain("custom:b:model2")
  })

  it("labels cloud rows after RPC normalization even when their plan is unreported", async () => {
    const { models } = ProvidersListModelsResultSchema.parse({
      models: [
        {
          name: "beam:cloud",
          providerId: "ollama",
          cloud: {},
          details: { format: "cloud" }
        },
        {
          name: "gemma4:31b-cloud",
          providerId: "ollama",
          cloud: { requiredPlan: "free" }
        },
        {
          name: "kimi-k3:cloud",
          providerId: "ollama",
          cloud: { requiredPlan: "pro" }
        },
        { name: "gemma4:12b", providerId: "ollama" }
      ],
      failures: []
    })
    expect(models[0].cloud).toBeUndefined()
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models,
      selectedModel: "beam:cloud",
      selectedModelRef: { providerId: "ollama", modelId: "beam:cloud" }
    })
    render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    fireEvent.click(await screen.findByRole("button", { name: "Ollama" }))
    expect(
      screen.getByText('model.menu.cloud_badge:{"plan":""}')
    ).toBeInTheDocument()
    expect(
      screen.getByText('model.menu.cloud_badge:{"plan":""}')
    ).toHaveAttribute("title", "model.menu.cloud_plan_unknown")
    /** Ollama's "free" plan charges credits, so the word is never shown. */
    expect(
      screen.getByText(
        'model.menu.cloud_badge:{"plan":" · model.menu.cloud_credits"}'
      )
    ).toHaveAttribute("title", "model.menu.cloud_credits_hint")
    expect(
      screen.getByText('model.menu.cloud_badge:{"plan":" · pro"}')
    ).toBeInTheDocument()
    expect(screen.getAllByText(/model.menu.cloud_badge/)).toHaveLength(3)
  })

  it("offers a compact pull entry for Ollama and re-lists it after a pull", async () => {
    const refreshProvider = vi.fn(async () => undefined)
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      ollamaEnabled: true,
      refreshProvider
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))

    fireEvent.click(await screen.findByRole("button", { name: "pull-entry" }))

    expect(refreshProvider).toHaveBeenCalledWith("ollama")
  })

  it("offers no pull entry when Ollama is not enabled", async () => {
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    await screen.findByRole("combobox")
    expect(screen.queryByRole("button", { name: "pull-entry" })).toBeNull()
  })

  /** An empty `/api/tags` is exactly when someone wants cloud models on. */
  it("offers Ollama's cloud toggle while Ollama lists no models", async () => {
    const storage = mockCloudModelsStorage()
    const toggleCloudModels = vi.fn(async () => storage.write(!storage.read()))
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models: remoteModels,
      selectedModel: "trustedrouter/cheap",
      selectedModelRef: {
        providerId: "custom:openai:remote",
        modelId: "trustedrouter/cheap"
      },
      ollamaEnabled: true,
      toggleCloudModels
    })
    render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    fireEvent.click(await screen.findByRole("button", { name: "Ollama" }))

    const cloudToggle = screen.getByRole("button", {
      name: "model.menu.cloud_models.label"
    })
    await waitFor(() => expect(cloudToggle).toBeEnabled())
    expect(cloudToggle).toHaveAttribute("aria-pressed", "false")
    fireEvent.click(cloudToggle)

    await waitFor(() => expect(toggleCloudModels).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(cloudToggle).toHaveAttribute("aria-pressed", "true")
    )
    fireEvent.click(cloudToggle)
    fireEvent.click(cloudToggle)
    await waitFor(() => expect(toggleCloudModels).toHaveBeenCalledTimes(3))
    await waitFor(() =>
      expect(cloudToggle).toHaveAttribute("aria-pressed", "true")
    )
    expect(setPlasmoStoredValue).not.toHaveBeenCalled()
  })

  it("follows another picker's saved setting while a toggle is pending", async () => {
    const storage = mockCloudModelsStorage()
    let finishToggle!: () => void
    const pendingToggle = new Promise<void>((resolve) => {
      finishToggle = resolve
    })
    const toggleCloudModels = vi.fn(async () => {
      storage.write(!storage.read())
      await pendingToggle
    })
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      toggleCloudModels
    })

    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    fireEvent.click(await screen.findByRole("button", { name: "Ollama" }))
    const cloudToggle = screen.getByRole("button", {
      name: "model.menu.cloud_models.label"
    })
    await waitFor(() => expect(cloudToggle).toBeEnabled())
    fireEvent.click(cloudToggle)
    await waitFor(() =>
      expect(cloudToggle).toHaveAttribute("aria-pressed", "true")
    )

    await act(async () => storage.write(false))
    expect(cloudToggle).toHaveAttribute("aria-pressed", "false")
    await act(async () => finishToggle())
    expect(cloudToggle).toHaveAttribute("aria-pressed", "false")
    fireEvent.click(cloudToggle)
    await waitFor(() => expect(storage.read()).toBe(true))
    expect(toggleCloudModels).toHaveBeenCalledTimes(2)
  })

  it("names the selected model in the trigger's accessible name", () => {
    render(<ModelMenu tooltipTextContent="Choose model" />)
    expect(
      screen.getByRole("button", { name: "Choose model · gemma-local" })
    ).toBeInTheDocument()
  })

  it("does not advertise its search popover as a listbox", () => {
    render(<ModelMenu tooltipTextContent="Choose model" />)
    expect(
      screen.getByRole("button", { name: /^Choose model/ })
    ).not.toHaveAttribute("aria-haspopup", "listbox")
  })

  it("re-asks stale catalogs when the menu opens", () => {
    render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )
    const { refreshStale } = useProviderModelsMock.mock.results.at(-1)!
      .value as { refreshStale: ReturnType<typeof vi.fn> }
    expect(refreshStale).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    expect(refreshStale).toHaveBeenCalledTimes(1)
  })

  it("switches provider catalogs while the row renderer stays virtualized", async () => {
    render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )

    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))

    await waitFor(() => {
      expect(screen.getByTestId("virtualized-models")).toHaveAttribute(
        "data-count",
        "1"
      )
    })

    fireEvent.click(screen.getByRole("button", { name: "Trusted Router" }))

    expect(screen.getByTestId("virtualized-models")).toHaveAttribute(
      "data-count",
      "455"
    )
    expect(screen.queryByText("remote/model-6")).not.toBeInTheDocument()

    fireEvent.change(
      screen.getByRole("combobox", { name: "model.menu.search_placeholder" }),
      {
        target: { value: "trustedrouter/cheap" }
      }
    )

    expect(screen.getByTestId("virtualized-models")).toHaveAttribute(
      "data-count",
      "1"
    )
    expect(screen.getByText("trustedrouter/cheap")).toBeInTheDocument()
  })

  it("falls back to an available provider when the active catalog disappears", async () => {
    const initialModels = useProviderModelsMock()
    const { rerender } = render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )

    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    fireEvent.click(screen.getByRole("button", { name: "Trusted Router" }))
    expect(screen.getByTestId("virtualized-models")).toHaveAttribute(
      "data-count",
      "455"
    )

    useProviderModelsMock.mockReturnValue({
      ...initialModels,
      models: initialModels.models.filter(
        (model: { providerId: string }) => model.providerId === "ollama"
      )
    })
    rerender(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId("virtualized-models")).toHaveAttribute(
        "data-count",
        "1"
      )
    })
    expect(screen.getByText("gemma-local")).toBeInTheDocument()
  })

  it("scrolls the provider rail without a visible thumb and keeps all-models pinned", () => {
    render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )

    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))

    const rail = screen.getByTestId("provider-rail-scroll")
    expect(rail.className).toContain("overflow-y-auto")
    expect(rail.className).toContain("scrollbar-none")

    expect(rail).toContainElement(
      screen.getByRole("button", { name: "Trusted Router" })
    )
    expect(rail).toContainElement(
      screen.getByRole("button", { name: "Ollama" })
    )
    expect(rail).not.toContainElement(
      screen.getByRole("button", { name: "model.menu.models_label" })
    )
  })

  it("names a rail provider in a tooltip instead of a native title", async () => {
    render(
      <ModelMenu
        trigger={<button type="button">Choose model</button>}
        tooltipTextContent="Choose model"
      />
    )
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    const button = screen.getByRole("button", { name: "Ollama" })
    expect(button).not.toHaveAttribute("title")
    fireEvent.pointerEnter(button)
    fireEvent.mouseEnter(button)
    fireEvent.mouseMove(button)
    expect(await screen.findByText(/^Ollama · \d+$/)).toBeInTheDocument()
  })

  it("keeps a provider that timed out in the rail, unverified, with a retry", async () => {
    const refreshProvider = vi.fn(async () => undefined)
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      refreshProvider,
      unverifiedProviders: [
        {
          providerId: "custom:openai:slow",
          providerName: "Slow Router",
          code: "unverified"
        }
      ]
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    fireEvent.click(screen.getByRole("button", { name: "Slow Router" }))
    expect(
      screen.getByText(/model\.menu\.providers_unverified/)
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/model\.menu\.providers_unreachable/)
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "model.menu.retry" }))
    expect(refreshProvider).toHaveBeenCalledWith("custom:openai:slow")
  })

  it("moves a highlighted row with the arrow keys and selects it with Enter", async () => {
    const setSelectedModel = vi.fn()
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      setSelectedModel
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    const search = await screen.findByRole("combobox", {
      name: "model.menu.search_placeholder"
    })
    fireEvent.click(screen.getByRole("button", { name: "Trusted Router" }))
    fireEvent.change(search, { target: { value: "remote/model-" } })

    const first = screen.getAllByRole("option")[0]
    expect(first).toHaveAttribute("aria-selected", "true")
    expect(search).toHaveAttribute("aria-activedescendant", first?.id)

    fireEvent.keyDown(search, { key: "ArrowDown" })
    const second = screen.getAllByRole("option")[1]
    expect(second).toHaveAttribute("aria-selected", "true")
    expect(search).toHaveAttribute("aria-activedescendant", second?.id)

    fireEvent.keyDown(search, { key: "Enter" })
    await waitFor(() =>
      expect(setSelectedModel).toHaveBeenCalledWith(
        "remote/model-1",
        "custom:openai:remote"
      )
    )
  })

  it("puts the full model id in a tooltip on each row", async () => {
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    expect(await screen.findByTitle("gemma-local")).toBeInTheDocument()
  })

  it("keeps embedding choice out of the picker and links to its settings", async () => {
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    await screen.findByRole("combobox")
    expect(screen.queryByTestId("model-menu-view-switch")).toBeNull()

    fireEvent.click(screen.getByTestId("model-menu-search-model-settings"))

    expect(openSettingsFocusMock).toHaveBeenCalledWith(
      "embeddings-model-select"
    )
  })

  it("shows one quiet size line per row and no quantization chip", async () => {
    useProviderModelsMock.mockReturnValue({
      ...useProviderModelsMock(),
      models: [
        {
          name: "gemma-local",
          model: "gemma-local",
          size: 0,
          providerId: "ollama",
          providerName: "Ollama",
          details: { parameter_size: "8B", quantization_level: "Q4_K_M" }
        }
      ]
    })
    render(<ModelMenu tooltipTextContent="Choose model" />)
    fireEvent.click(screen.getByRole("button", { name: /^Choose model/ }))
    expect(await screen.findByText("8B")).toBeInTheDocument()
    expect(screen.queryByText("Q4_K_M")).toBeNull()
  })
})
