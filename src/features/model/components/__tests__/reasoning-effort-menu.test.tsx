import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { OllamaProvider } from "@/lib/providers/ollama"
import { ProviderId, ProviderType } from "@/lib/providers/types"
import { ReasoningEffortMenu } from "../reasoning-effort-menu"

const { useProviderModelsMock, useModelConfigMock, updateModelConfigMock } =
  vi.hoisted(() => ({
    useProviderModelsMock: vi.fn(),
    useModelConfigMock: vi.fn(),
    updateModelConfigMock: vi.fn()
  }))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: useProviderModelsMock
}))

vi.mock("@/features/model/hooks/use-model-config", () => ({
  useModelConfig: useModelConfigMock
}))

vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: {
    getProviderForModel: async () =>
      new OllamaProvider({
        id: ProviderId.OLLAMA,
        type: ProviderType.OLLAMA,
        enabled: true,
        name: "Ollama",
        baseUrl: "http://localhost:11434"
      })
  }
}))

const renderMenu = () => {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <ReasoningEffortMenu />
    </QueryClientProvider>
  )
}

describe("ReasoningEffortMenu", () => {
  afterEach(() => vi.restoreAllMocks())

  beforeEach(() => {
    useModelConfigMock.mockReturnValue([
      { reasoning_effort: "auto" },
      updateModelConfigMock
    ])
    useProviderModelsMock.mockReturnValue({
      models: [
        {
          name: "gpt-5.6-sol",
          providerId: "openai",
          capabilityHints: {
            reasoning: {
              supportedEfforts: ["low", "medium", "high"],
              canDisable: true,
              canEnable: true,
              mandatory: false,
              source: "model-metadata"
            }
          }
        }
      ],
      selectedModel: "gpt-5.6-sol",
      selectedProviderId: "openai"
    })
  })

  it("moves the selected model's effort along its own scale", async () => {
    renderMenu()

    const trigger = screen.getByRole("button", {
      name: "settings.model.parameters.reasoning_effort.label"
    })
    expect(useModelConfigMock).toHaveBeenCalledWith("gpt-5.6-sol", "openai")

    expect(trigger).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    expect(
      document.getElementById(trigger.getAttribute("aria-controls") ?? "")
    ).toBeInTheDocument()
    /** The trigger carries the same label, so pick the range input. */
    const controls = await screen.findAllByLabelText(
      "settings.model.parameters.reasoning_effort.label"
    )
    const slider = controls.find(
      (element) => element.tagName === "INPUT"
    ) as HTMLInputElement

    /** none, auto, low, medium, high — the model's own levels, in order. */
    fireEvent.change(slider, { target: { value: "4" } })

    expect(updateModelConfigMock).toHaveBeenCalledWith({
      reasoning_effort: "high"
    })
  })

  it("draws one stop per level the model offers", async () => {
    renderMenu()

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.model.parameters.reasoning_effort.label"
      })
    )
    await screen.findAllByLabelText(
      "settings.model.parameters.reasoning_effort.label"
    )

    /** none, auto, low, medium, high. */
    expect(document.querySelectorAll("[data-slot=slider-mark]")).toHaveLength(5)
  })

  /**
   * The dots under the filled range were drawn in the muted colour and
   * vanished against it, so the steps below the value could not be seen.
   */
  it("marks every stop the filled range covers", async () => {
    useModelConfigMock.mockReturnValue([
      { reasoning_effort: "medium" },
      updateModelConfigMock
    ])
    renderMenu()

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.model.parameters.reasoning_effort.label"
      })
    )
    await screen.findAllByLabelText(
      "settings.model.parameters.reasoning_effort.label"
    )

    const marks = [...document.querySelectorAll("[data-slot=slider-mark]")]
    /** none, auto, low, medium covered; high not. */
    expect(marks.map((mark) => mark.hasAttribute("data-covered"))).toEqual([
      true,
      true,
      true,
      true,
      false
    ])
  })

  it("returns the effort to the provider's own default", async () => {
    useModelConfigMock.mockReturnValue([
      { reasoning_effort: "high" },
      updateModelConfigMock
    ])
    renderMenu()

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.model.parameters.reasoning_effort.label"
      })
    )
    fireEvent.click(
      await screen.findByRole("button", {
        name: "settings.model.parameters.reasoning_effort.reset"
      })
    )

    expect(updateModelConfigMock).toHaveBeenCalledWith({
      reasoning_effort: "auto"
    })
  })

  it("offers Off and On for a selected Ollama model that reports thinking", async () => {
    useProviderModelsMock.mockReturnValue({
      models: [{ name: "gemma4:12b", providerId: "ollama" }],
      selectedModel: "gemma4:12b",
      selectedProviderId: "ollama",
      selectedProviderCapabilities: { modelDetails: true },
      canProbeSelectedProvider: true
    })
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({ capabilities: ["completion", "thinking"] })
      )
    renderMenu()

    const label = "settings.model.parameters.reasoning_effort.label"
    fireEvent.click(await screen.findByRole("button", { name: label }))
    const slider = await screen.findByLabelText(label, { selector: "input" })
    expect(slider).toHaveAttribute(
      "aria-valuetext",
      "settings.model.parameters.reasoning_effort.options.auto"
    )
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(slider).toHaveAttribute("max", "2")

    fireEvent.change(slider, { target: { value: "0" } })
    expect(updateModelConfigMock).toHaveBeenCalledWith({
      reasoning_effort: "none"
    })
  })

  it("stays hidden when the selected model has no reliable effort control", () => {
    useProviderModelsMock.mockReturnValue({
      models: [{ name: "babbage-002", providerId: "openai" }],
      selectedModel: "babbage-002",
      selectedProviderId: "openai"
    })

    renderMenu()

    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })
})
