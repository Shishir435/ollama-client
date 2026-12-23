import { create } from "zustand"
import { browser } from "@/lib/browser-api"
import {
  WORKSPACE_KEY,
  chatWorkspaceKey,
  emptyCatalog,
  findWorkspace,
  readCatalog,
  updateCatalog,
  workspaceById,
  type Catalog
} from "@/lib/workspaces/catalog"
import type { SelectedModelRef } from "@/types"

/** `staleModelFor` is the workspace whose preferred model is no longer offered. */
export const useWorkspaceStore = create<{
  catalog: Catalog
  active: string
  staleModelFor: string
}>(() => ({ catalog: emptyCatalog(), active: "", staleModelFor: "" }))
/** A missing workspace reads as Default here; background policy still throws. */
export const useWorkspace = () =>
  useWorkspaceStore(({ catalog, active }) => findWorkspace(catalog, active))

let loading: Promise<void> | undefined
export function loadWorkspaces() {
  loading ??= readCatalog()
    .then((catalog) => {
      useWorkspaceStore.setState({ catalog, active: catalog.active })
    })
    .finally(() => {
      loading = undefined
    })
  return loading
}

/** Re-read after another window changed or deleted a workspace. */
export async function reloadWorkspaces() {
  const catalog = await readCatalog()
  const { active } = useWorkspaceStore.getState()
  useWorkspaceStore.setState({
    catalog,
    active: findWorkspace(catalog, active) ? active : ""
  })
}

/** Other windows can edit settings or move the open chat. Switching a different
 * window's workspace alone must never take this window away from its draft. */
export function watchWorkspaces(current: () => string | null) {
  let revision = 0
  const onChange = (changes: Record<string, unknown>, area: string) => {
    if (area !== "local" || !Object.hasOwn(changes, WORKSPACE_KEY)) return
    const request = ++revision
    void readCatalog()
      .then((catalog) => {
        if (request !== revision) return
        const session = current()
        const state = useWorkspaceStore.getState()
        const owner = session
          ? chatWorkspaceKey(catalog, session)
          : state.active
        const active = findWorkspace(catalog, owner) ? owner : ""
        useWorkspaceStore.setState({ catalog, active })
      })
      .catch(() => {
        /* Keep the last known restrictions if reading fails. */
      })
  }
  browser.storage.onChanged.addListener(onChange)
  return () => {
    revision++
    browser.storage.onChanged.removeListener(onChange)
  }
}

export const inWorkspace = (
  session: { id: string },
  state = useWorkspaceStore.getState()
) => chatWorkspaceKey(state.catalog, session.id) === state.active

export const assignChat = async (id: string, key: string) => {
  const catalog = await updateCatalog((data) => {
    if (workspaceById(data, key)) data.membership[id] = key
    else delete data.membership[id]
  })
  useWorkspaceStore.setState({ catalog })
}

export async function setWorkspaceModel(key: string, model: SelectedModelRef) {
  const catalog = await updateCatalog((data) => {
    const workspace = workspaceById(data, key)
    if (workspace) workspace.model = model
  })
  useWorkspaceStore.setState({ catalog })
}
