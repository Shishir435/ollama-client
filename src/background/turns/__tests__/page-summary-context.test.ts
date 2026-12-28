import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  tab: vi.fn(),
  read: vi.fn(),
  access: vi.fn(),
  pageSwitch: vi.fn(),
  save: vi.fn(),
  local: true,
  window: 16_384
}))
vi.mock("@/lib/browser-api", () => ({ browser: { tabs: { get: mocks.tab } } }))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  readTabContent: mocks.read
}))
vi.mock("@/lib/browser-tab-access", () => ({
  classifyTabAccess: mocks.access,
  queryActiveTab: vi.fn()
}))
vi.mock("@/application/context/chat-context-switches", () => ({
  readChatContextSwitch: mocks.pageSwitch
}))
vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: { getProviderForModel: async () => ({ config: {} }) }
}))
vi.mock("@/lib/providers/effective-context", () => ({
  resolveProviderNumCtx: async () => mocks.window
}))
vi.mock("@/lib/repositories/model-configs", () => ({
  getResolvedModelConfig: async () => ({ system: "Be kind." })
}))
vi.mock("@/lib/repositories/turn-runs", () => ({ saveTurnPage: mocks.save }))
vi.mock("@/background/lib/chat-prompt", () => ({
  resolveSystemPrompt: async () => "Be kind."
}))
vi.mock("@/lib/workspaces/catalog", () => ({ workspaceFor: async () => null }))
vi.mock("@/lib/workspaces/policy", () => ({
  isLocalModel: () => mocks.local,
  isOwnNetworkModel: () => mocks.local
}))

import type { BuildRagContextOptions } from "@/application/context/build-context"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { withPageSummary } from "../page-summary-context"

const long = "A sentence about something. ".repeat(1500)
const page = { id: "7", title: "Page", content: long }

const plan = (
  options: Partial<BuildRagContextOptions>,
  images?: unknown[]
): Promise<BuildRagContextOptions> => {
  const base = {
    messages: [],
    hasTabContext: false,
    tabDocuments: [],
    contextText: "",
    ...options
  } as unknown as BuildRagContextOptions
  return withPageSummary(
    {
      id: "turn",
      sessionId: "s",
      request: {
        context: { selectedModel: "m", browserTabId: 7 },
        userMessage: { role: "user", content: "", images }
      }
    } as unknown as TurnSubmission,
    base
  )
}
const attached = (rawInput: string, more = {}) =>
  plan({ rawInput, hasTabContext: true, tabDocuments: [page], ...more })

describe("planning a page summary", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.local = true
    mocks.window = 16_384
    mocks.tab.mockResolvedValue({
      id: 7,
      url: "https://example.com/a",
      title: "Page"
    })
    mocks.read.mockResolvedValue({ success: true, html: long, title: "Page" })
    mocks.access.mockResolvedValue("ok")
    mocks.pageSwitch.mockResolvedValue(true)
  })

  it("splits a long page only for a summary of it", async () => {
    expect((await attached("Summarize this page.")).pageSummary).toHaveProperty(
      "sections"
    )
    expect((await attached("Who wrote it?")).pageSummary).toBeUndefined()
    mocks.local = false
    mocks.window = 131_072
    expect((await attached("Summarize this page.")).pageSummary).toBe("whole")
  })

  it("reads the page in front of the reader when the message names it", async () => {
    const onActivityEvent = vi.fn()
    const options = await plan({
      rawInput: "summarize this page",
      onActivityEvent
    })
    expect(onActivityEvent.mock.calls[0][0]).toMatchObject([
      { kind: "reading_page", status: "running", inputPreview: "Page" }
    ])
    expect(options).toMatchObject({
      hasTabContext: true,
      tabDocuments: [{ id: "7", title: "Page", content: long }]
    })
    expect(options.tabDocuments[0].page?.address).toBeTruthy()
    expect(options.pageSummary).toHaveProperty("sections")
    expect(mocks.save).toHaveBeenCalledWith("turn", options.tabDocuments[0])
  })

  it("does not read a page the message does not point at", async () => {
    await plan({ rawInput: "Who wrote it?" })
    await plan({
      rawInput: "Summarize",
      messages: [{ role: "user", content: "Hi" }]
    })
    await plan({ rawInput: "summarize this page", replayOfUserMessageId: 3 })
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it.each([
    ["the Page switch is off", () => mocks.pageSwitch.mockResolvedValue(false)],
    ["the site is excluded", () => mocks.access.mockResolvedValue("excluded")],
    [
      "the tab is private",
      () =>
        mocks.tab.mockResolvedValue({
          url: "https://example.com/a",
          incognito: true
        })
    ]
  ])("reads nothing when %s", async (_, arrange) => {
    arrange()
    const options = await plan({ rawInput: "summarize this page" })
    expect(mocks.read).not.toHaveBeenCalled()
    expect(options.hasTabContext).toBe(false)
    expect(options.pageSummary).toBeUndefined()
  })

  it("drops the text when the tab moved on meanwhile", async () => {
    mocks.tab
      .mockResolvedValueOnce({ url: "https://example.com/a", title: "Page" })
      .mockResolvedValue({ url: "https://example.com/b", title: "Other" })
    const options = await plan({ rawInput: "summarize this page" })
    expect(options.hasTabContext).toBe(false)
  })

  it("leaves a message about a file or a picture to the model", async () => {
    const files = [{ text: "x", metadata: {} }] as never
    expect((await attached("Summarize", { files })).pageSummary).toBeUndefined()
    const image = [{}]
    expect((await plan({ rawInput: "Summarize" }, image)).pageSummary).toBe(
      undefined
    )
    expect(
      (await plan({ rawInput: "Summarize this page" }, image)).pageSummary
    ).toBeDefined()
  })
})
