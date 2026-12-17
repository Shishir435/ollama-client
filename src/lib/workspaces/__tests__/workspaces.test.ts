import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  currentRetrievalPolicy,
  resolveRetrievalPolicy
} from "@/application/context/retrieval-policy"
import { browser } from "@/lib/browser-api"
import { getKnowledgeSetFileIds } from "@/lib/knowledge/knowledge-sets"
import type { ToolDefinition } from "@/lib/tools/types"
import {
  WORKSPACE_KEY,
  emptyCatalog,
  isPageLink,
  readCatalog,
  updateCatalog,
  workspaceFor,
  workspaceSwitch,
  type Workspace
} from "../catalog"
import { isLocalModel, workspaceAllowsTool } from "../policy"

vi.mock("@/lib/repositories/chat-history", () => ({
  getContextOverrides: async () => ({})
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: async () => true
}))
vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  DEFAULT_KNOWLEDGE_SET_ID: "default",
  getActiveKnowledgeSet: async () => ({ id: "global" }),
  getKnowledgeSetFileIds: vi.fn(async (id: string) => [id + "-file"])
}))

const workspace: Workspace = {
  id: "research",
  name: "Research",
  knowledgeSetId: "papers",
  instructions: "Cite sources",
  localOnly: false,
  disabledTools: ["history"],
  disabledConnectors: ["private"],
  pages: []
}
const local = { ...workspace, id: "personal", localOnly: true }
const request = { sessionId: "r", memoryEnabled: true, groundedOnlyMode: false }

describe("workspace policies", () => {
  beforeEach(() => {
    let saved: Record<string, unknown> = {
      [WORKSPACE_KEY]: {
        active: "personal",
        items: [workspace, local],
        membership: { r: "research", p: "personal" }
      }
    }
    vi.mocked(browser.storage.local.get).mockImplementation(async () =>
      structuredClone(saved)
    )
    vi.mocked(browser.storage.local.set).mockImplementation(async (changes) => {
      saved = structuredClone(changes)
    })
  })
  it("resolves the chat owner even when a different workspace is open", async () => {
    expect(await workspaceFor("r")).toEqual(workspace)
    expect(await workspaceFor("old")).toBeUndefined()
    expect(await resolveRetrievalPolicy(request)).toMatchObject({
      fileIds: ["papers-file"],
      knowledgeSetId: "papers",
      memoryEnabled: false
    })
    expect(
      await resolveRetrievalPolicy({ ...request, sessionId: "old" })
    ).toMatchObject({ fileIds: ["global-file"], memoryEnabled: true })
  })
  it("scopes a chat not created yet to the workspace it will join", async () => {
    const draft = { memoryEnabled: true, groundedOnlyMode: false }
    expect(
      await resolveRetrievalPolicy({ ...draft, draftWorkspaceId: "research" })
    ).toMatchObject({
      fileIds: ["papers-file"],
      knowledgeSetId: "papers",
      memoryEnabled: false,
      ragEnabled: true
    })
    expect(
      await resolveRetrievalPolicy({ ...draft, draftWorkspaceId: "personal" })
    ).toMatchObject({ fileIds: [], ragEnabled: false, memoryEnabled: false })
    /** An existing chat keeps its own scope. */
    expect(
      await resolveRetrievalPolicy({
        ...draft,
        sessionId: "old",
        draftWorkspaceId: "research"
      })
    ).toMatchObject({ fileIds: ["global-file"], memoryEnabled: true })
  })
  it("limits every replay to the current set and honors local-only restrictions", async () => {
    const policy = await resolveRetrievalPolicy(request)
    await updateCatalog((data) => {
      data.items[0].knowledgeSetId = "other"
    })
    expect((await currentRetrievalPolicy(policy))?.ragEnabled).toBe(false)
    vi.mocked(getKnowledgeSetFileIds).mockClear()
    expect(
      await resolveRetrievalPolicy({ ...request, sessionId: "p" })
    ).toMatchObject({ fileIds: [], ragEnabled: false, memoryEnabled: false })
    expect(getKnowledgeSetFileIds).not.toHaveBeenCalled()
  })
  it("persists concurrent edits without modifying synced settings", async () => {
    await Promise.all([
      updateCatalog((data) => {
        data.membership.a = "personal"
      }),
      updateCatalog((data) => {
        data.membership.b = "research"
      })
    ])
    expect((await readCatalog()).membership).toMatchObject({
      a: "personal",
      b: "research"
    })
    expect(browser.storage.sync.set).not.toHaveBeenCalled()
  })
  it("refuses to run a chat with an orphaned policy", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      [WORKSPACE_KEY]: { ...emptyCatalog(), membership: { r: "removed" } }
    })
    await expect(workspaceFor("r")).rejects.toThrow("Workspace unavailable")
  })
  it("keeps working when one stored workspace is invalid", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      [WORKSPACE_KEY]: {
        active: "gone",
        items: [
          { ...workspace, disabledTools: ["history", "renamed"] },
          { id: "broken", name: "Broken", localOnly: "yes" },
          { nope: true }
        ],
        membership: { r: "research", b: "broken", x: 4 }
      }
    })
    const catalog = await readCatalog()
    expect(catalog.active).toBe("")
    expect(catalog.items[0].disabledTools).toEqual(["history"])
    expect(catalog.items).toHaveLength(2)
    expect(catalog.items[1]).toMatchObject({
      id: "broken",
      localOnly: true,
      disabledConnectors: []
    })
    expect(catalog.membership).toEqual({ r: "research", b: "broken" })
  })
  it("still saves the catalog when a damaged workspace lost its set", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      [WORKSPACE_KEY]: {
        active: "",
        items: [workspace, { id: "broken", name: "Broken", localOnly: "yes" }],
        membership: { b: "broken" }
      }
    })
    const next = await updateCatalog((data) => {
      data.active = "research"
    })
    expect(next.active).toBe("research")
    expect(next.items[1]).toMatchObject({
      id: "broken",
      knowledgeSetId: "recovered-broken",
      localOnly: true
    })
    expect(next.membership).toEqual({ b: "broken" })
  })
  it("reads an unparseable catalog as empty", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      [WORKSPACE_KEY]: "garbage"
    })
    expect(await readCatalog()).toEqual(emptyCatalog())
  })
  it("releases chats only for a workspace the change deleted", async () => {
    await updateCatalog((data) => {
      data.membership.orphan = "never-existed"
      data.items = data.items.filter((w) => w.id !== "research")
    })
    const { membership } = await readCatalog()
    expect(membership.r).toBeUndefined()
    expect(membership.orphan).toBe("never-existed")
    expect(membership.p).toBe("personal")
  })
  it("narrows per-chat choices, connector availability and device permissions", () => {
    const tool: ToolDefinition = {
      name: "list_issues",
      description: "Issues",
      category: "external",
      connectorId: "private",
      parameters: { type: "object", properties: {} }
    }
    expect(workspaceAllowsTool(workspace, tool)).toBe(false)
    expect(
      workspaceAllowsTool(workspace, { ...tool, connectorId: "public" })
    ).toBe(true)
    expect(workspaceAllowsTool(local, { ...tool, connectorId: "public" })).toBe(
      false
    )
    expect(
      workspaceAllowsTool(workspace, {
        ...tool,
        name: "search_bookmarks",
        connectorId: undefined
      })
    ).toBe(false)
    expect(workspaceSwitch(workspace, "tabs", true, false)).toBe(false)
    expect(workspaceSwitch(workspace, "tabs", undefined, true)).toBe(true)
    expect(
      workspaceSwitch(
        { ...workspace, disabledTools: ["browser"] },
        "tabs",
        undefined,
        true
      )
    ).toBe(false)
    expect(workspaceSwitch(workspace, "web", undefined, false)).toBe(false)
    expect(workspaceSwitch(workspace, "web", undefined, true)).toBe(true)
    expect(workspaceSwitch(workspace, "web", true, false)).toBe(true)
    expect(workspaceSwitch(workspace, "web", false, true)).toBe(false)
    expect(workspaceSwitch(local, "web", true, true)).toBe(false)
  })
  it("rejects cloud tags, external providers and unsafe bookmark links", () => {
    const endpoint = { id: "ollama", baseUrl: "http://localhost:11434" }
    expect(isLocalModel(endpoint, "test")).toBe(true)
    expect(isLocalModel(endpoint, "test:cloud")).toBe(false)
    expect(
      isLocalModel({ ...endpoint, baseUrl: "https://example.org" }, "test")
    ).toBe(false)
    expect(isPageLink("https://example.org/docs")).toBe(true)
    for (const url of [
      "javascript:void(0)",
      "chrome://settings",
      "file:///tmp/notes",
      "https://a:b@example.org"
    ])
      expect(isPageLink(url)).toBe(false)
  })
})
