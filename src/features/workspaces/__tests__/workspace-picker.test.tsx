import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useLeaveQuestion } from "@/features/sessions/stores/temporary-chat"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import type { Catalog, Workspace } from "@/lib/workspaces/catalog"
import { useWorkspaceStore } from "../store"
import WorkspacePicker from "../workspace-picker"

const mocks = vi.hoisted(() => ({
  updateCatalog: vi.fn(),
  reloadWorkspaces: vi.fn(),
  createKnowledgeSet: vi.fn(),
  deleteKnowledgeSet: vi.fn(),
  setCurrentSessionId: vi.fn(),
  createSession: vi.fn(),
  session: { current: "chat-1" as string | null, sessions: [] as unknown[] }
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/lib/workspaces/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspaces/catalog")>()),
  updateCatalog: mocks.updateCatalog
}))

vi.mock("../store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../store")>()),
  reloadWorkspaces: mocks.reloadWorkspaces
}))

vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  createKnowledgeSet: mocks.createKnowledgeSet,
  deleteKnowledgeSet: mocks.deleteKnowledgeSet
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: {
    getState: () => ({
      currentSessionId: mocks.session.current,
      sessions: mocks.session.sessions,
      createSession: mocks.createSession,
      setCurrentSessionId: mocks.setCurrentSessionId
    })
  },
  useChatSessions: () => ({ currentSessionId: mocks.session.current })
}))

vi.mock("@/features/chat/stores/load-stream-store", () => ({
  loadStreamStore: {
    getState: () => ({ isLoading: false, isStreaming: false })
  },
  useLoadStream: () => ({ isLoading: false, isStreaming: false })
}))

vi.mock("@/features/knowledge/components/document-library", () => ({
  default: () => null
}))

/** Stands in for the form so the picker's save path can be driven directly. */
vi.mock("../workspace-editor", () => ({
  selectClass: "",
  WorkspaceEditor: ({ save }: { save: (next: Workspace) => void }) => (
    <button
      type="button"
      onClick={() =>
        save({
          id: "new",
          name: "New",
          instructions: "",
          knowledgeSetId: "",
          pages: [],
          localOnly: false,
          disabledTools: [],
          disabledConnectors: []
        })
      }>
      editor-save
    </button>
  )
}))

const workspace = (id: string, localOnly: boolean): Workspace => ({
  id,
  name: id,
  instructions: "",
  knowledgeSetId: "set",
  pages: [],
  localOnly,
  disabledTools: [],
  disabledConnectors: []
})

const seed = (active: string) => {
  const catalog: Catalog = {
    active,
    items: [
      workspace("local-a", true),
      workspace("local-b", true),
      workspace("remote", false)
    ],
    membership: { "chat-1": active }
  }
  useWorkspaceStore.setState({ catalog, active })
  mocks.updateCatalog.mockImplementation(
    async (change: (data: Catalog) => void) => {
      const data = structuredClone(catalog)
      change(data)
      return data
    }
  )
  return catalog
}

const openMove = () => {
  fireEvent.click(screen.getByRole("button", { name: "workspaces.move" }))
}

describe("WorkspacePicker", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.session.current = "chat-1"
    mocks.reloadWorkspaces.mockResolvedValue(undefined)
    mocks.deleteKnowledgeSet.mockResolvedValue(undefined)
  })

  it("asks before a workspace switch ends a temporary chat, and never offers to move it", async () => {
    seed("local-a")
    const id = createTemporaryChatId("local-a")
    mocks.session.current = id
    mocks.session.sessions = [{ id, messages: [{ id: 1 }] }]
    const answer = (leave: boolean) =>
      waitFor(() => {
        const { answer } = useLeaveQuestion.getState()
        expect(answer).toBeDefined()
        answer?.(leave)
      })
    try {
      render(<WorkspacePicker onChange={vi.fn()} />)
      expect(
        screen.queryByRole("button", { name: "workspaces.move" })
      ).not.toBeInTheDocument()
      const switchTo = (value: string) =>
        fireEvent.change(screen.getByLabelText("workspaces.title"), {
          target: { value }
        })
      switchTo("remote")
      await answer(false)
      await waitFor(() =>
        expect(useLeaveQuestion.getState().answer).toBeUndefined()
      )
      expect(useWorkspaceStore.getState().active).toBe("local-a")
      expect(mocks.setCurrentSessionId).not.toHaveBeenCalled()
      expect(mocks.createSession).not.toHaveBeenCalled()

      await waitFor(() =>
        expect(screen.getByLabelText("workspaces.title")).toBeEnabled()
      )
      switchTo("remote")
      await answer(true)
      await waitFor(() =>
        expect(useWorkspaceStore.getState().active).toBe("remote")
      )
    } finally {
      mocks.session.sessions = []
    }
  })

  it("asks before moving a chat out of a local-only workspace", async () => {
    seed("local-a")
    const onChange = vi.fn()
    render(<WorkspacePicker onChange={onChange} />)
    openMove()

    fireEvent.click(screen.getByRole("button", { name: "workspaces.default" }))
    const dialog = await screen.findByRole("alertdialog")
    expect(within(dialog).getByText("workspaces.unrestricted")).toBeVisible()
    expect(mocks.updateCatalog).not.toHaveBeenCalled()

    fireEvent.click(
      within(dialog).getByRole("button", { name: "workspaces.move" })
    )
    await waitFor(() => expect(mocks.updateCatalog).toHaveBeenCalledTimes(1))
    const data = structuredClone(useWorkspaceStore.getState().catalog)
    const change = mocks.updateCatalog.mock.calls[0][0] as (d: Catalog) => void
    change(data)
    expect(data.membership["chat-1"]).toBeUndefined()
    expect(data.active).toBe("")
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith("chat-1")
  })

  it("does not move when the confirmation is cancelled", async () => {
    seed("local-a")
    render(<WorkspacePicker onChange={vi.fn()} />)
    openMove()

    fireEvent.click(screen.getByRole("button", { name: "remote" }))
    const dialog = await screen.findByRole("alertdialog")
    fireEvent.click(
      within(dialog).getByRole("button", { name: "common.cancel" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(mocks.updateCatalog).not.toHaveBeenCalled()
  })

  it("moves between local-only workspaces without asking", async () => {
    seed("local-a")
    render(<WorkspacePicker onChange={vi.fn()} />)
    openMove()

    fireEvent.click(screen.getByRole("button", { name: "local-b" }))

    await waitFor(() => expect(mocks.updateCatalog).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    const data = structuredClone(useWorkspaceStore.getState().catalog)
    const change = mocks.updateCatalog.mock.calls[0][0] as (d: Catalog) => void
    change(data)
    expect(data.membership["chat-1"]).toBe("local-b")
  })

  it("reports a workspace deleted in another window and reloads", async () => {
    seed("local-a")
    render(<WorkspacePicker onChange={vi.fn()} />)
    openMove()
    mocks.updateCatalog.mockRejectedValue(new Error("Workspace unavailable"))

    fireEvent.click(screen.getByRole("button", { name: "local-b" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "workspaces.gone"
    )
    expect(mocks.reloadWorkspaces).toHaveBeenCalledTimes(1)
  })

  it("shows a generic write error for other failures without reloading", async () => {
    seed("local-a")
    render(<WorkspacePicker onChange={vi.fn()} />)
    openMove()
    mocks.updateCatalog.mockRejectedValue(new Error("disk full"))

    fireEvent.click(screen.getByRole("button", { name: "local-b" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "settings.write_failed"
    )
    expect(mocks.reloadWorkspaces).not.toHaveBeenCalled()
  })

  it("deletes the knowledge set it created when the catalog write fails", async () => {
    seed("")
    render(<WorkspacePicker onChange={vi.fn()} />)
    mocks.createKnowledgeSet.mockResolvedValue({ id: "set-new" })
    mocks.updateCatalog.mockRejectedValue(new Error("disk full"))

    fireEvent.click(screen.getByRole("button", { name: "workspaces.create" }))
    fireEvent.click(await screen.findByRole("button", { name: "editor-save" }))

    await waitFor(() =>
      expect(mocks.deleteKnowledgeSet).toHaveBeenCalledWith("set-new")
    )
    expect(mocks.createKnowledgeSet).toHaveBeenCalledWith({ name: "New" })
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "settings.write_failed"
    )
  })
})
