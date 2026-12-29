import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { RegenerateButton } from "../regenerate-button"

const { useProviderModelsMock } = vi.hoisted(() => ({
  useProviderModelsMock: vi.fn()
}))

/** The menu itself is the real one; only what it reads is replaced. */
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: useProviderModelsMock
}))
vi.mock("@/features/model/hooks/use-provider-icons", () => ({
  useProviderIcons: () => ({})
}))
vi.mock("@/features/model/hooks/use-model-info", () => ({
  useModelInfo: () => ({ modelInfo: null })
}))
vi.mock("@/features/model/hooks/use-model-capability-tags", () => ({
  modelTagsKey: (providerId: string, model: string) => `${providerId}:${model}`,
  useModelCapabilityTags: () => ({})
}))
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent
  }: {
    data: { name: string }[]
    itemContent: (index: number, item: unknown) => ReactNode
  }) => (
    <div>
      {data.map((item, index) => (
        <div key={item.name}>{itemContent(index, item)}</div>
      ))}
    </div>
  )
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const chevron = () =>
  screen.getByRole("button", { name: "chat.actions.regenerate_with_model" })

const searchHasFocus = () =>
  waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus())

const menuIsClosed = () =>
  waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument())

describe("RegenerateButton", () => {
  beforeEach(() => {
    useProviderModelsMock.mockReset().mockReturnValue({
      models: ["gemma-local", "qwen-local"].map((name) => ({
        name,
        model: name,
        size: 0,
        providerId: "ollama",
        providerName: "Ollama",
        details: { family: "gemma" }
      })),
      refreshStale: vi.fn(async () => undefined),
      isLoading: false,
      selectedModel: "gemma-local",
      selectedModelRef: { providerId: "ollama", modelId: "gemma-local" },
      unavailableProviders: [],
      unverifiedProviders: []
    })
  })

  it("reads no models until the menu is asked for", () => {
    render(<RegenerateButton model="gemma-local" onSelectModel={vi.fn()} />)
    expect(useProviderModelsMock).not.toHaveBeenCalled()
  })

  it("opens on the first click, regenerates with the picked model and opens again", async () => {
    const onSelectModel = vi.fn()
    render(
      <RegenerateButton model="gemma-local" onSelectModel={onSelectModel} />
    )
    chevron().focus()
    fireEvent.click(chevron())
    await searchHasFocus()

    fireEvent.click(screen.getByRole("button", { name: /qwen-local/ }))
    expect(onSelectModel).toHaveBeenCalledExactlyOnceWith({
      providerId: "ollama",
      modelId: "qwen-local"
    })
    await menuIsClosed()

    fireEvent.click(chevron())
    await searchHasFocus()
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" })
    await menuIsClosed()
    await waitFor(() => expect(chevron()).toHaveFocus())
    expect(onSelectModel).toHaveBeenCalledOnce()
  })
})
