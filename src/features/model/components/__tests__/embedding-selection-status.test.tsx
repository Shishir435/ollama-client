import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { DEFAULT_EMBEDDING_CONFIG } from "@/lib/constants"
import { EmbeddingModelSelector } from "../embedding-config/embedding-model-selector"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children, disabled }: any) => (
    <select
      aria-label="embedding model"
      disabled={disabled}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectLabel: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectGroup: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => (
    <option value={value}>{children}</option>
  )
}))

vi.mock("@/features/model/components/model-pull-inline", () => ({
  ModelPullInline: ({ model }: { model: string }) => <p>pull {model}</p>
}))

describe("embedding provider identity", () => {
  it("keeps same-named recommended models distinct and passes the selected provider to confirmation", () => {
    const selected = vi.fn()
    render(
      <EmbeddingModelSelector
        selectedModel="bge-m3:latest"
        config={{
          ...DEFAULT_EMBEDDING_CONFIG,
          sharedEmbeddingProviderId: "custom:first"
        }}
        embeddingModels={
          [
            {
              name: "bge-m3:latest",
              providerId: "custom:first",
              providerName: "First"
            },
            {
              name: "bge-m3:latest",
              providerId: "custom:second",
              providerName: "Second"
            }
          ] as any
        }
        hasAdvancedModels={false}
        isRebuilding={false}
        rebuildProgress={null}
        modelsLoaded
        onModelPulled={vi.fn()}
        onModelSelected={selected}
        onToggleShowAdvanced={vi.fn()}
      />
    )
    const second = screen.getByRole("option", {
      name: "bge-m3:latest (Second)"
    }) as HTMLOptionElement
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: second.value }
    })
    expect(selected).toHaveBeenCalledWith("bge-m3:latest", "custom:second")
    expect(
      screen.getByRole("option", { name: "bge-m3:latest (First)" })
    ).toBeInTheDocument()
  })
})

it.each([true, false])(
  "keeps the selector disabled and controls the starting notice explicitly (%s)",
  (showRebuildNotice) => {
    render(
      <EmbeddingModelSelector
        selectedModel="all-minilm:latest"
        config={DEFAULT_EMBEDDING_CONFIG}
        embeddingModels={[]}
        hasAdvancedModels={false}
        isRebuilding
        showRebuildNotice={showRebuildNotice}
        rebuildProgress={null}
        modelsLoaded
        onModelPulled={vi.fn()}
        onModelSelected={vi.fn()}
        onToggleShowAdvanced={vi.fn()}
      />
    )
    expect(screen.getByRole("combobox")).toBeDisabled()
    const notice = screen.queryByText(
      "settings.embeddings.rebuild_index.status_starting"
    )
    if (showRebuildNotice) expect(notice).toBeInTheDocument()
    else expect(notice).toBeNull()
  }
)

describe("a server model that is not installed", () => {
  const show = (props: object) =>
    render(
      <EmbeddingModelSelector
        selectedModel="embeddinggemma:latest"
        config={{
          ...DEFAULT_EMBEDDING_CONFIG,
          sharedEmbeddingProviderId: "ollama"
        }}
        embeddingModels={[]}
        hasAdvancedModels={false}
        isRebuilding={false}
        rebuildProgress={null}
        modelsLoaded
        onModelPulled={vi.fn()}
        onModelSelected={vi.fn()}
        onToggleShowAdvanced={vi.fn()}
        {...props}
      />
    )

  it("offers a multilingual model and its download", () => {
    show({})
    expect(
      screen.getAllByRole("option", { name: "embeddinggemma:latest (Ollama)" })
    ).toHaveLength(1)
    expect(screen.getByText("pull embeddinggemma:latest")).toBeInTheDocument()
  })

  it.each([
    [
      "the installed one",
      [{ name: "bge-m3:latest", providerId: "ollama" }],
      "bge-m3:latest"
    ],
    ["the recommended one", [], "embeddinggemma:latest"]
  ])(
    "starts on %s when none was chosen, once",
    (_name, embeddingModels, best) => {
      const onModelSelected = vi.fn()
      const props = {
        suggest: true,
        selectedModel: "all-minilm:latest",
        embeddingModels,
        onModelSelected
      }
      show(props).unmount()
      expect(onModelSelected).toHaveBeenCalledExactlyOnceWith(best, "ollama")
    }
  )

  it.each([
    ["the lists are loading", { modelsLoaded: false }],
    ["an index is being rebuilt for the chosen one", { isRebuilding: true }]
  ])("does not start on one while %s", (_name, props) => {
    const onModelSelected = vi.fn()
    show({ suggest: true, onModelSelected, ...props })
    expect(onModelSelected).not.toHaveBeenCalled()
  })

  it("lists it once when it is installed under another tag", () => {
    show({
      selectedModel: "embeddinggemma:300m",
      embeddingModels: [{ name: "embeddinggemma:300m", providerId: "ollama" }]
    })
    expect(
      screen.getAllByRole("option", { name: /embeddinggemma/ })
    ).toHaveLength(1)
  })

  it.each([
    [
      "it is installed",
      {
        embeddingModels: [
          { name: "embeddinggemma:latest", providerId: "ollama" }
        ]
      }
    ],
    ["the lists are still loading", { modelsLoaded: false }],
    [
      "another server holds it",
      {
        config: {
          ...DEFAULT_EMBEDDING_CONFIG,
          sharedEmbeddingProviderId: "lm-studio"
        }
      }
    ]
  ])("offers no download when %s", (_name, props) => {
    show(props)
    expect(screen.queryByText(/^pull /)).toBeNull()
  })
})
