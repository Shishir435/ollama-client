import { renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { WORKSPACE_KEY, emptyCatalog } from "@/lib/workspaces/catalog"
import {
  assignChat,
  reloadWorkspaces,
  useWorkspace,
  useWorkspaceStore
} from "../store"

const research = {
  id: "research",
  name: "Research",
  instructions: "",
  knowledgeSetId: "papers",
  localOnly: false,
  disabledTools: [],
  disabledConnectors: [],
  pages: []
}

describe("workspace store", () => {
  beforeEach(() => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      [WORKSPACE_KEY]: { ...emptyCatalog(), items: [research] }
    })
    vi.mocked(browser.storage.local.set).mockResolvedValue(undefined)
    useWorkspaceStore.setState({
      catalog: emptyCatalog(),
      active: "ghost",
      staleModelFor: ""
    })
  })
  it("reads a missing active workspace as Default instead of throwing", () => {
    const { result } = renderHook(() => useWorkspace())
    expect(result.current).toBeUndefined()
  })
  it("falls back to Default when the active workspace was deleted elsewhere", async () => {
    await reloadWorkspaces()
    expect(useWorkspaceStore.getState().active).toBe("")
    useWorkspaceStore.setState({ active: "research" })
    await reloadWorkspaces()
    expect(useWorkspaceStore.getState().active).toBe("research")
  })
  it("refuses to assign a chat to a missing workspace", async () => {
    await expect(assignChat("chat", "ghost")).rejects.toThrow(
      "Workspace unavailable"
    )
  })
})
