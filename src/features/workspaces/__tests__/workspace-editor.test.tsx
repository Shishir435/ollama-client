import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Workspace } from "@/lib/workspaces/catalog"
import { WorkspaceEditor } from "../workspace-editor"

const mocks = vi.hoisted(() => ({
  listKnowledgeSets: vi.fn(),
  loadConnectors: vi.fn(),
  providerState: {
    models: [] as { name: string; providerId: string }[],
    enabledProviders: [] as { id: string }[],
    providersKnown: true,
    isLoading: false
  }
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { model?: string }) =>
      values?.model ? `${key}:${values.model}` : key
  })
}))

vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  listKnowledgeSets: mocks.listKnowledgeSets
}))

vi.mock("@/features/connectors/hooks/connector-commands", () => ({
  loadConnectors: mocks.loadConnectors
}))

vi.mock("@/features/connectors/hooks/use-chat-connector-selection", () => ({
  isOfferableConnector: () => true
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => mocks.providerState
}))

/** Only the loopback provider counts as local. */
vi.mock("@/lib/workspaces/policy", () => ({
  isLocalModel: (provider: { id: string }) => provider.id === "ollama"
}))

const base: Workspace = {
  id: "w1",
  name: "Research",
  instructions: "",
  knowledgeSetId: "",
  pages: [],
  localOnly: false,
  disabledTools: [],
  disabledConnectors: []
}

const renderEditor = async (initial: Workspace) => {
  const save = vi.fn()
  await act(async () => {
    render(
      <WorkspaceEditor
        initial={initial}
        save={save}
        busy={false}
        remove={vi.fn()}
      />
    )
  })
  return save
}

/** Click the label: the switch is a span, so clicking it directly toggles twice in jsdom. */
const toggleLocal = () => fireEvent.click(screen.getByText("workspaces.local"))

const modelSelect = () =>
  screen.getAllByRole("combobox")[0] as HTMLSelectElement
const optionLabels = () =>
  Array.from(modelSelect().options).map((option) => option.textContent)

describe("WorkspaceEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listKnowledgeSets.mockResolvedValue([])
    mocks.loadConnectors.mockResolvedValue([])
    mocks.providerState.models = [
      { name: "llama3", providerId: "ollama" },
      { name: "gpt-4o", providerId: "openai" }
    ]
    mocks.providerState.enabledProviders = [{ id: "ollama" }, { id: "openai" }]
    mocks.providerState.providersKnown = true
    mocks.providerState.isLoading = false
  })

  it("offers every chat model while the workspace is not local-only", async () => {
    await renderEditor(base)
    expect(optionLabels()).toEqual([
      "workspaces.inherit",
      "llama3 · ollama",
      "gpt-4o · openai"
    ])
  })

  it("offers only local models when local-only", async () => {
    await renderEditor({ ...base, localOnly: true })
    expect(optionLabels()).toEqual(["workspaces.inherit", "llama3 · ollama"])
  })

  it("clears a remote selected model when local-only is turned on", async () => {
    const save = await renderEditor({
      ...base,
      model: { providerId: "openai", modelId: "gpt-4o" }
    })
    expect(modelSelect().value).toBe(JSON.stringify(["openai", "gpt-4o"]))

    toggleLocal()

    expect(modelSelect().value).toBe("")
    expect(optionLabels()).toEqual(["workspaces.inherit", "llama3 · ollama"])
    fireEvent.click(screen.getByRole("button", { name: "common.save" }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ localOnly: true, model: undefined })
    )
  })

  it("keeps a local selected model when local-only is turned on", async () => {
    await renderEditor({
      ...base,
      model: { providerId: "ollama", modelId: "llama3" }
    })
    toggleLocal()
    expect(modelSelect().value).toBe(JSON.stringify(["ollama", "llama3"]))
  })

  it("labels a model that is no longer offered as unavailable", async () => {
    await renderEditor({
      ...base,
      model: { providerId: "ollama", modelId: "retired" }
    })
    expect(optionLabels()).toContain("workspaces.unavailable:retired")
  })

  it("does not call a model unavailable while providers still load", async () => {
    mocks.providerState.isLoading = true
    await renderEditor({
      ...base,
      model: { providerId: "ollama", modelId: "retired" }
    })
    expect(optionLabels()).toContain("retired")
    expect(optionLabels()).not.toContain("workspaces.unavailable:retired")
  })

  it("resets a knowledge set that no longer exists to the new-set choice", async () => {
    mocks.listKnowledgeSets.mockResolvedValue([{ id: "s1", name: "Papers" }])
    const save = await renderEditor({ ...base, knowledgeSetId: "deleted" })

    await screen.findByRole("option", { name: "Papers" })
    await waitFor(() =>
      expect(
        (screen.getAllByRole("combobox")[1] as HTMLSelectElement).value
      ).toBe("")
    )
    fireEvent.click(screen.getByRole("button", { name: "common.save" }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeSetId: "" })
    )
  })

  it("keeps a knowledge set that still exists", async () => {
    mocks.listKnowledgeSets.mockResolvedValue([{ id: "s1", name: "Papers" }])
    const save = await renderEditor({ ...base, knowledgeSetId: "s1" })

    await screen.findByRole("option", { name: "Papers" })
    fireEvent.click(screen.getByRole("button", { name: "common.save" }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeSetId: "s1" })
    )
  })
})
