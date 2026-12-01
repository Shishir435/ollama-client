import type { PublicConnector } from "@ollama-client/contracts/connector-rpc"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  hasUnsavedSettings,
  useUnsavedChangesStore
} from "@/features/settings/stores/unsaved-changes-store"
import {
  EMPTY_NEW_CONNECTOR,
  useConnectorAddStore
} from "../../stores/connector-add-store"
import { ConnectorEditor } from "../connector-editor"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const stored: PublicConnector = {
  id: "c1",
  type: "mcp-http",
  name: "Docs",
  url: "https://docs.example.com/mcp",
  enabled: true,
  auth: { kind: "none" },
  hasSecret: false,
  status: "ok",
  tools: []
} as unknown as PublicConnector

describe("ConnectorEditor", () => {
  beforeEach(() => {
    act(() => {
      useUnsavedChangesStore.getState().clear()
      useConnectorAddStore.setState({ draft: EMPTY_NEW_CONNECTOR })
    })
  })

  it("guards an edit until it is discarded or saved back to the stored values", () => {
    render(
      <ConnectorEditor connector={stored} onSave={vi.fn()} onCancel={vi.fn()} />
    )
    expect(hasUnsavedSettings()).toBe(false)

    const url = screen.getByDisplayValue(stored.url)
    fireEvent.change(url, {
      target: { value: "https://other.example.com/mcp" }
    })
    expect(hasUnsavedSettings()).toBe(true)
    expect(screen.getByText("settings.providers.unsaved")).toBeInTheDocument()

    fireEvent.change(url, { target: { value: stored.url } })
    expect(hasUnsavedSettings()).toBe(false)
  })

  it("starts a new connector with an empty URL and keeps the draft across a remount", () => {
    const first = render(
      <ConnectorEditor onSave={vi.fn()} onCancel={vi.fn()} />
    )
    const url = screen.getByPlaceholderText("https://example.com/mcp")
    expect(url).toHaveValue("")

    fireEvent.change(url, { target: { value: "https://mine.example.com/mcp" } })
    expect(hasUnsavedSettings()).toBe(false)
    first.unmount()

    render(<ConnectorEditor onSave={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByPlaceholderText("https://example.com/mcp")).toHaveValue(
      "https://mine.example.com/mcp"
    )
  })

  it("guards a new connector once a credential is typed, which no draft keeps", () => {
    act(() =>
      useConnectorAddStore.setState({
        draft: { ...EMPTY_NEW_CONNECTOR, authKind: "bearer" }
      })
    )
    render(<ConnectorEditor onSave={vi.fn()} onCancel={vi.fn()} />)
    const secret = document.querySelector<HTMLInputElement>(
      'input[id$="-secret"]'
    )
    if (!secret) throw new Error("no credential field")
    fireEvent.change(secret, { target: { value: "sk-typed" } })
    expect(hasUnsavedSettings()).toBe(true)
    fireEvent.change(secret, { target: { value: "" } })
    expect(hasUnsavedSettings()).toBe(false)
  })
})
