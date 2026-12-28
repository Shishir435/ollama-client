import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  tab: vi.fn(),
  activeTab: vi.fn(),
  read: vi.fn(),
  access: vi.fn(),
  pageSwitch: vi.fn(),
  workspace: vi.fn(),
  capabilities: vi.fn(),
  readsOpenPage: vi.fn()
}))
vi.mock("@/lib/browser-api", () => ({ browser: { tabs: { get: mocks.tab } } }))
vi.mock("@/lib/browser-tab-access", () => ({
  classifyTabAccess: mocks.access,
  queryActiveTab: mocks.activeTab
}))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  readTabContent: mocks.read
}))
vi.mock("@/application/context/chat-context-switches", () => ({
  readChatContextSwitch: mocks.pageSwitch
}))
vi.mock("@/lib/workspaces/catalog", () => ({ workspaceFor: mocks.workspace }))
vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: { getProviderForModel: async () => ({ config: {} }) }
}))
vi.mock("@/background/lib/resolve-model-tools", () => ({
  resolveModelCapabilities: mocks.capabilities
}))
vi.mock("@/background/lib/image-only-model", () => ({
  isImageOnlyModel: () => false
}))
vi.mock("@/lib/open-page", () => ({ readsOpenPage: mocks.readsOpenPage }))

import type { BuildRagContextOptions } from "@/application/context/build-context"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { withOpenPage } from "../open-page-context"

const ask = (
  rawInput: string,
  options: Partial<BuildRagContextOptions> = {},
  request: { images?: unknown[]; browserTabId?: number } = { browserTabId: 7 }
) =>
  withOpenPage(
    {
      id: "turn",
      sessionId: "s",
      request: {
        context: { selectedModel: "m", browserTabId: request.browserTabId },
        userMessage: { role: "user", content: rawInput, images: request.images }
      }
    } as unknown as TurnSubmission,
    {
      rawInput,
      messages: [],
      hasTabContext: false,
      tabDocuments: [],
      contextText: "",
      ...options
    } as unknown as BuildRagContextOptions
  )
const question = "How long does the battery last?"

describe("bringing the open page to a model without tools", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.tab.mockResolvedValue({
      id: 7,
      url: "https://example.com/a",
      title: "Page"
    })
    mocks.read.mockResolvedValue({ success: true, html: "Text", title: "Page" })
    mocks.access.mockResolvedValue("ok")
    mocks.pageSwitch.mockResolvedValue(true)
    mocks.workspace.mockResolvedValue(undefined)
    mocks.capabilities.mockResolvedValue({
      capabilities: { toolCalling: false },
      states: {}
    })
    mocks.readsOpenPage.mockResolvedValue(true)
  })

  it("reads it as it stands, and the whole of it when the message names it", async () => {
    const options = await ask(question)
    expect(options.openPage).toMatchObject({ id: "7", content: "Text" })
    expect(options.hasTabContext).toBe(false)
    expect(mocks.read.mock.lastCall?.[1]).toMatchObject({ asShown: true })

    await ask("What does this page say about the battery?")
    expect(mocks.read.mock.lastCall?.[1]).toMatchObject({ asShown: false })
  })

  it("finds the open page when an answer is asked for again", async () => {
    mocks.activeTab.mockResolvedValue({ id: 9 })
    expect((await ask(question, {}, {})).openPage?.id).toBe("9")
  })

  it.each<[string, () => ReturnType<typeof ask>]>([
    ["a page came along", () => ask(question, { hasTabContext: true })],
    ["a file came along", () => ask(question, { files: [{}] as never })],
    [
      "the chat has files",
      () => ask(question, { retrievalPolicy: { fileIds: ["f"] } as never })
    ],
    [
      "a picture came along",
      () => ask(question, {}, { images: [{}], browserTabId: 7 })
    ],
    ["it is a greeting", () => ask("hello")],
    ["it is empty", () => ask(" ")]
  ])("leaves the page alone when %s", async (_, run) => {
    expect((await run()).openPage).toBeUndefined()
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it.each([
    [
      "the model can ask for it",
      () => mocks.readsOpenPage.mockResolvedValue(false)
    ],
    [
      "Page is off in this chat",
      () => mocks.pageSwitch.mockResolvedValue(false)
    ],
    ["the site is excluded", () => mocks.access.mockResolvedValue("excluded")],
    [
      "the workspace is local only",
      () => mocks.workspace.mockResolvedValue({ localOnly: true })
    ]
  ])("reads nothing when %s", async (_, arrange) => {
    arrange()
    expect((await ask(question)).openPage).toBeUndefined()
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it("still asks the question when the page cannot be read, but not when stopped", async () => {
    mocks.capabilities.mockRejectedValueOnce(new Error("no server"))
    expect((await ask(question)).openPage).toBeUndefined()
    mocks.read.mockRejectedValueOnce(new Error("tab closed"))
    expect((await ask(question)).openPage).toBeUndefined()

    const controller = new AbortController()
    controller.abort()
    mocks.read.mockRejectedValueOnce(controller.signal.reason)
    await expect(ask(question, { signal: controller.signal })).rejects.toThrow()
  })
})
