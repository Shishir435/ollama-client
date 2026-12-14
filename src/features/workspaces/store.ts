import { create } from "zustand"
import { browser } from "@/lib/browser-api"
import {
  WORKSPACE_KEY,
  emptyCatalog,
  readCatalog,
  updateCatalog,
  workspaceById,
  type Catalog
} from "@/lib/workspaces/catalog"
import type { SelectedModelRef } from "@/types"

export const useWorkspaceStore = create<{ catalog: Catalog; active: string }>(
  () => ({ catalog: emptyCatalog(), active: "" })
)
export const useWorkspace = () =>
  useWorkspaceStore(({ catalog, active }) => workspaceById(catalog, active))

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
        const active = session
          ? (catalog.membership[session] ?? "")
          : catalog.items.some((w) => w.id === state.active)
            ? state.active
            : ""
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
) => (state.catalog.membership[session.id] ?? "") === state.active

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
