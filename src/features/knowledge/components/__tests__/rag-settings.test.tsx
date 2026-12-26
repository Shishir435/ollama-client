import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import { DEFAULT_EMBEDDING_CONFIG } from "@/lib/constants"
import { RAGSettings } from "../rag-settings"

const mocks = vi.hoisted(() => ({
  setConfig: vi.fn(),
  setRetrievalTopK: vi.fn()
}))

vi.mock("@/hooks/use-setting", async () => {
  const { DEFAULT_EMBEDDING_CONFIG: config } = await import("@/lib/constants")
  return { useSetting: () => [config, mocks.setConfig, { isLoading: false }] }
})
vi.mock("@/lib/config/knowledge-config", async (original) => ({
  ...(await original<typeof import("@/lib/config/knowledge-config")>()),
  knowledgeConfig: {
    getQuestionPrompt: async () => "",
    setRetrievalTopK: mocks.setRetrievalTopK
  }
}))
vi.mock("@/lib/knowledge/knowledge-sets", async (original) => ({
  ...(await original<typeof import("@/lib/knowledge/knowledge-sets")>()),
  getActiveKnowledgeSetId: async () => "",
  listKnowledgeSets: async () => []
}))
vi.mock("@/lib/workspaces/catalog", async (original) => ({
  ...(await original<typeof import("@/lib/workspaces/catalog")>()),
  readCatalog: async () => ({ active: "", items: [], membership: {} })
}))
vi.mock("@/components/settings/settings-disclosure", async (original) => ({
  ...(await original<
    typeof import("@/components/settings/settings-disclosure")
  >()),
  SettingsLevelGate: ({ children }: { children: React.ReactNode }) => children
}))
vi.mock("@/components/settings", async (original) => ({
  ...(await original<typeof import("@/components/settings")>()),
  SettingsSliderField: (props: {
    label: React.ReactNode
    value: number
    onValueChange: (value: number) => void
  }) => (
    <button type="button" onClick={() => props.onValueChange(props.value + 1)}>
      {props.label}
    </button>
  )
}))

beforeEach(() => {
  vi.resetAllMocks()
})

/** Chat search reads the second setting, so one without the other does nothing. */
it("saves the passage limit where both settings and chat search read it", async () => {
  render(<RAGSettings />)
  fireEvent.click(
    await screen.findByRole("button", {
      name: "model.embedding_config.search_limit_label"
    })
  )
  const limit = DEFAULT_EMBEDDING_CONFIG.defaultSearchLimit + 1
  expect(mocks.setRetrievalTopK).toHaveBeenCalledExactlyOnceWith(limit)
  expect(
    mocks.setConfig.mock.lastCall?.[0](DEFAULT_EMBEDDING_CONFIG)
  ).toMatchObject({ defaultSearchLimit: limit })
})
