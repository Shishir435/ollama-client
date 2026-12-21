import { act, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ estimate: vi.fn() }))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? key + " " + JSON.stringify(values) : key
  })
}))
vi.mock("@/components/actions", () => ({
  TooltipActionButton: ({
    label,
    tooltip
  }: {
    label: string
    tooltip: React.ReactNode
  }) => (
    <div>
      <span data-testid="label">{label}</span>
      {tooltip}
    </div>
  )
}))
vi.mock("@/features/model/hooks/use-tool-token-estimate", () => ({
  useToolTokenEstimate: mocks.estimate
}))
vi.mock("@/features/model/hooks/use-selected-model-capabilities", () => ({
  useSelectedModelCapabilities: () => ({
    modelRef: { modelId: "m", providerId: "p" },
    capabilities: { contextLength: 10_000 },
    isResolving: false
  })
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => ({ currentSessionId: "s1" }) },
  useChatSessionStore: (select: (state: Record<string, unknown>) => unknown) =>
    select({
      currentSessionId: "s1",
      sessions: [{ id: "s1", messages: [], disabledConnectorIds: ["c"] }]
    })
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  useChatContextSwitch: () => [true, vi.fn(), true]
}))
vi.mock("@/features/tabs/hooks/use-open-tab", () => ({
  useOpenTabs: () => ({ tabs: [] })
}))
vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: () => ({ selectedTabIds: [], setSelectedTabIds: vi.fn() })
}))
vi.mock("@/features/workspaces/store", () => ({
  useWorkspace: () => undefined
}))
vi.mock("@/hooks/use-setting", () => ({ useSetting: () => [{}] }))
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock("../../../stores/load-stream-store", () => ({
  useLoadStream: () => ({ isLoading: false, isStreaming: false })
}))
vi.mock("../../../stores/selection-context-store", () => ({
  useSelectionContext: () => ({ items: [], remove: vi.fn() })
}))
vi.mock("../../../lib/compact-conversation", () => ({
  compactBranch: vi.fn()
}))
vi.mock("../../preview-sheet", () => ({ PreviewSheet: () => null }))
vi.mock("../../file-attachment-display", () => ({
  FileAttachmentDisplay: () => null
}))
vi.mock("../../message-image-display", () => ({
  MessageImageDisplay: () => null
}))

import { compactBranch } from "../../../lib/compact-conversation"
import { chatInputStore } from "../../../stores/chat-input-store"
import ContextCapacity from "../context-capacity"

const props = {
  autoScreenshot: false,
  files: [],
  images: [],
  removeFile: vi.fn(),
  removeImage: vi.fn(),
  tabs: {},
  tabsOn: false
}

const instructions = () =>
  Number(
    screen
      .getByText("smart.instructions")
      .closest("div")
      ?.querySelector("dd")
      ?.textContent?.replace(/\D/g, "")
  )

describe("ContextCapacity tool definitions", () => {
  beforeEach(() => vi.clearAllMocks())

  it("adds the tool-definition tokens to the instructions segment", () => {
    mocks.estimate.mockReturnValue(undefined)
    const { unmount } = render(<ContextCapacity {...props} />)
    const base = instructions()
    unmount()

    mocks.estimate.mockReturnValue({ toolTokens: 3000 })
    render(<ContextCapacity {...props} />)

    expect(instructions() - base).toBeGreaterThanOrEqual(3450)
    expect(instructions() - base).toBeLessThanOrEqual(3451)
    expect(mocks.estimate).toHaveBeenLastCalledWith(
      "m",
      "p",
      "s1",
      expect.stringContaining("c"),
      { files: [], groundedOnlyMode: true }
    )
  })

  it("asks for tool pricing with the staged files' index ids", () => {
    mocks.estimate.mockReturnValue({ toolTokens: 0 })
    const staged = (fileId?: string) => ({
      file: new File(["x"], "a.txt"),
      status: "success",
      result: { text: "x", metadata: { fileName: "a.txt", fileId } }
    })
    render(
      <ContextCapacity
        {...props}
        files={
          [
            staged("f1"),
            staged(),
            { file: new File(["y"], "b.txt"), status: "processing" }
          ] as never
        }
      />
    )

    expect(mocks.estimate).toHaveBeenLastCalledWith(
      "m",
      "p",
      "s1",
      expect.any(String),
      expect.objectContaining({ files: ["f1", ""] })
    )
  })

  it("leaves out tools that do not fit, as the send does", () => {
    mocks.estimate.mockReturnValue({ toolTokens: 0 })
    const { unmount } = render(<ContextCapacity {...props} />)
    const bare = instructions()
    unmount()

    mocks.estimate.mockReturnValue({ toolTokens: 12_000 })
    render(<ContextCapacity {...props} />)
    expect(instructions()).toBe(bare)
    expect(screen.getByTestId("label").textContent).not.toContain("smart.over")
  })

  it("flags over capacity once the message does not fit without tools", () => {
    mocks.estimate.mockReturnValue({ toolTokens: 12_000 })
    chatInputStore.setState({ input: "word ".repeat(8000) })
    render(<ContextCapacity {...props} />)

    expect(screen.getByTestId("label").textContent).toContain("smart.over")
    act(() => chatInputStore.setState({ input: "" }))
  })

  it("counts a browser-data tool only once the draft asks for it", () => {
    mocks.estimate.mockReturnValue({
      toolTokens: 0,
      intentToolTokens: { search_bookmarks: 2000 }
    })
    chatInputStore.setState({ input: "hello" })
    const { unmount } = render(<ContextCapacity {...props} />)
    const plain = instructions()
    unmount()

    chatInputStore.setState({ input: "search my bookmarks for recipes" })
    render(<ContextCapacity {...props} />)
    expect(instructions() - plain).toBeGreaterThanOrEqual(2000)
    chatInputStore.setState({ input: "" })
  })

  it("uses the provider's output allowance as the reserve", () => {
    mocks.estimate.mockReturnValue({ toolTokens: 0, outputReserve: 8000 })
    render(<ContextCapacity {...props} />)

    expect(
      screen.getByText("smart.output").closest("div")?.textContent
    ).toContain("8,000")
  })

  it("compacts for a request made before the panel loaded", () => {
    vi.mocked(compactBranch).mockResolvedValue("summary")
    mocks.estimate.mockReturnValue({ toolTokens: 0 })
    chatInputStore.setState({ compactRequested: true })
    render(<ContextCapacity {...props} />)

    expect(compactBranch).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().compactRequested).toBeUndefined()
  })

  it("compacts when a failed message asks for it", () => {
    mocks.estimate.mockReturnValue({ toolTokens: 0 })
    vi.mocked(compactBranch).mockResolvedValue("summary")
    render(<ContextCapacity {...props} />)
    act(() => chatInputStore.setState({ compactRequested: true }))

    expect(compactBranch).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().compactRequested).toBeUndefined()
  })
})
