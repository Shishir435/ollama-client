import type {
  ConnectorAuthKind,
  ConnectorType
} from "@ollama-client/contracts/connector-rpc"
import { create } from "zustand"
import type { LocalServerEntry } from "@/lib/connectors/mcp-config"

export type AddMode = "popular" | "import" | "registry" | "manual" | "bridge"

/** The fields of a not-yet-saved connector. Never holds a credential. */
export interface NewConnectorDraft {
  type: ConnectorType
  name: string
  url: string
  authKind: ConnectorAuthKind
  headerName: string
}

export const EMPTY_NEW_CONNECTOR: NewConnectorDraft = {
  type: "mcp-http",
  name: "",
  url: "",
  authKind: "none",
  headerName: ""
}

interface ConnectorAddState {
  mode: AddMode
  /** Whether the "other ways to add" group is open. */
  othersOpen: boolean
  /** Local servers collected for the bridge, kept until it is connected. */
  planEntries: LocalServerEntry[]
  draft: NewConnectorDraft
  setMode: (mode: AddMode) => void
  setOthersOpen: (open: boolean) => void
  setPlanEntries: (entries: LocalServerEntry[]) => void
  setDraft: (draft: NewConnectorDraft) => void
  resetDraft: () => void
}

/**
 * What the user has half-done in the add flow. Leaving the Connectors tab
 * unmounts it, so the draft and the bridge plan live here for the page's
 * lifetime. Ephemeral by design: nothing is persisted and secrets never enter.
 */
export const useConnectorAddStore = create<ConnectorAddState>((set) => ({
  mode: "popular",
  othersOpen: false,
  planEntries: [],
  draft: EMPTY_NEW_CONNECTOR,
  setMode: (mode) => set({ mode }),
  setOthersOpen: (othersOpen) => set({ othersOpen }),
  setPlanEntries: (planEntries) => set({ planEntries }),
  setDraft: (draft) => set({ draft }),
  resetDraft: () => set({ draft: EMPTY_NEW_CONNECTOR })
}))
