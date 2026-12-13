import { z } from "zod"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants/keys"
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

export async function readCatalog(): Promise<Catalog> {
  const raw = (await browser.storage.local.get(WORKSPACE_KEY))?.[WORKSPACE_KEY]
  return raw === undefined ? emptyCatalog() : schema.parse(raw)
}

/** A missing policy for an assigned chat must never silently permit a remote turn. */
export function workspaceById(catalog: Catalog, key: string) {
  if (!key) return undefined
  const workspace = catalog.items.find((item) => item.id === key)
  if (!workspace) throw new Error("Workspace unavailable")
  return workspace
}

export const workspaceFor = async (sessionId?: string) => {
  if (!sessionId) return undefined
  const catalog = await readCatalog()
  return workspaceById(catalog, catalog.membership[sessionId] ?? "")
}

export function updateCatalog(change: (catalog: Catalog) => void) {
  return withStorageWriteLock(WORKSPACE_KEY, async () => {
    const catalog = await readCatalog()
    change(catalog)
    const next = schema.parse(catalog)
    workspaceById(next, next.active)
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
  if (key === "tabs") return device && (choice ?? true)
  if (workspace?.localOnly) return false
  if (workspace)
    return !workspace.disabledTools.includes(key) && (choice ?? true)
  return choice ?? device
}
