import { z } from "zod"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants/keys"
import { logger } from "@/lib/logger"
import { withStorageWriteLock } from "@/lib/storage/storage-write-lock"
import { TOOL_FAMILIES } from "@/lib/tools/tool-families"
import type { ChatContextSwitch } from "@/types/chat"

export const WORKSPACE_KEY = STORAGE_KEYS.WORKSPACES.CATALOG

export const isPageLink = (value: string) => {
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) && !url.username && !url.password
  } catch {
    return false
  }
}

const id = z.string().min(1)
const workspaceSchema = z.object({
  id,
  name: z.string().trim().min(1).max(60),
  instructions: z.string().max(8000),
  model: z.object({ providerId: id, modelId: id }).optional(),
  knowledgeSetId: id,
  localOnly: z.boolean(),
  disabledTools: z.array(z.enum(TOOL_FAMILIES)),
  disabledConnectors: z.array(id),
  pages: z.array(
    z.object({ title: z.string(), url: z.string().refine(isPageLink) })
  )
})

const schema = z.object({
  active: z.string(),
  items: z.array(workspaceSchema),
  membership: z.record(id, id)
})
export type Workspace = z.infer<typeof workspaceSchema>
export type Catalog = z.infer<typeof schema>
export const emptyCatalog = (): Catalog => ({
  active: "",
  items: [],
  membership: {}
})

const pageSchema = workspaceSchema.shape.pages.element
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * A workspace that no longer parses must not lock the whole catalog. Unknown
 * tool families and bad saved pages are dropped; anything else invalid becomes
 * a local-only placeholder with every tool off, so chats assigned to it stay
 * restricted instead of silently turning into unrestricted remote chats.
 */
function recoverWorkspace(raw: unknown): Workspace | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return undefined
  const cleaned = {
    ...raw,
    disabledTools: Array.isArray(raw.disabledTools)
      ? raw.disabledTools.filter((tool) =>
          (TOOL_FAMILIES as unknown[]).includes(tool)
        )
      : raw.disabledTools,
    pages: Array.isArray(raw.pages)
      ? raw.pages.filter((page) => pageSchema.safeParse(page).success)
      : raw.pages
  }
  const parsed = workspaceSchema.safeParse(cleaned)
  if (parsed.success) return parsed.data
  logger.warn("Stored workspace is invalid; restricting it", "Workspaces", {
    id: raw.id
  })
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 60) : ""
  /**
   * The placeholder must pass the write schema too, or every later save of
   * the catalog fails. A missing set id points at an empty set; the editor
   * drops it and creates a real one on the next save. A placeholder that
   * still fails is dropped: its chats then fail closed as unavailable.
   */
  const placeholder = workspaceSchema.safeParse({
    id: raw.id,
    name: name || raw.id.trim().slice(0, 60),
    instructions:
      typeof raw.instructions === "string"
        ? raw.instructions.slice(0, 8000)
        : "",
    knowledgeSetId:
      typeof raw.knowledgeSetId === "string" && raw.knowledgeSetId
        ? raw.knowledgeSetId
        : `recovered-${raw.id}`,
    localOnly: true,
    disabledTools: [...TOOL_FAMILIES],
    disabledConnectors: [],
    pages: []
  })
  return placeholder.success ? placeholder.data : undefined
}

export function parseCatalog(raw: unknown): Catalog {
  if (!isRecord(raw)) {
    logger.warn("Stored workspace catalog is unreadable", "Workspaces")
    return emptyCatalog()
  }
  const items: Workspace[] = []
  for (const item of Array.isArray(raw.items) ? raw.items : []) {
    const workspace = recoverWorkspace(item)
    if (workspace && !items.some((w) => w.id === workspace.id))
      items.push(workspace)
  }
  const membership: Record<string, string> = {}
  if (isRecord(raw.membership))
    for (const [chat, key] of Object.entries(raw.membership))
      if (chat && typeof key === "string" && key) membership[chat] = key
  const active =
    typeof raw.active === "string" && items.some((w) => w.id === raw.active)
      ? raw.active
      : ""
  return { active, items, membership }
}

export async function readCatalog(): Promise<Catalog> {
  const raw = (await browser.storage.local.get(WORKSPACE_KEY))?.[WORKSPACE_KEY]
  return raw === undefined ? emptyCatalog() : parseCatalog(raw)
}

export const findWorkspace = (catalog: Catalog, key: string) =>
  key ? catalog.items.find((item) => item.id === key) : undefined

const UNAVAILABLE = "Workspace unavailable"
export const isWorkspaceUnavailable = (error: unknown) =>
  error instanceof Error && error.message === UNAVAILABLE

/** A missing policy for an assigned chat must never silently permit a remote turn. */
export function workspaceById(catalog: Catalog, key: string) {
  if (!key) return undefined
  const workspace = findWorkspace(catalog, key)
  if (!workspace) throw new Error(UNAVAILABLE)
  return workspace
}

export const workspaceFor = async (sessionId?: string) => {
  if (!sessionId) return undefined
  const catalog = await readCatalog()
  return workspaceById(catalog, catalog.membership[sessionId] ?? "")
}

/** A chat's workspace or, before the chat exists, the workspace it will join. */
export const workspaceForScope = async (
  sessionId?: string,
  draftWorkspaceId?: string
) => {
  if (sessionId) return workspaceFor(sessionId)
  return draftWorkspaceId
    ? findWorkspace(await readCatalog(), draftWorkspaceId)
    : undefined
}

export function updateCatalog(change: (catalog: Catalog) => void) {
  return withStorageWriteLock(WORKSPACE_KEY, async () => {
    const catalog = await readCatalog()
    const before = new Set(catalog.items.map((item) => item.id))
    change(catalog)
    const next = schema.parse(catalog)
    workspaceById(next, next.active)
    /** Only a workspace deleted by this change releases its chats. */
    for (const [chat, key] of Object.entries(next.membership))
      if (before.has(key) && !next.items.some((item) => item.id === key))
        delete next.membership[chat]
    await browser.storage.local.set({ [WORKSPACE_KEY]: next })
    return next
  })
}

export function workspaceSwitch(
  workspace: Workspace | undefined,
  key: ChatContextSwitch,
  choice: boolean | undefined,
  device: boolean
) {
  if (key === "tabs")
    return (
      device &&
      (choice ?? true) &&
      (!workspace ||
        workspace.localOnly ||
        !workspace.disabledTools.includes("browser"))
    )
  if (workspace?.localOnly) return false
  if (workspace)
    return !workspace.disabledTools.includes(key) && (choice ?? device)
  return choice ?? device
}
