import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MCP_CATALOG } from "@/lib/connectors/catalog"
import { BridgePanel } from "../connector-add-panels"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const toast = vi.fn()
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast })
}))

const TOKEN = "github_pat_SECRET123"

const github = MCP_CATALOG.find((entry) => entry.id === "github")!
const plan = {
  entries: [github.build({ token: TOKEN })],
  add: vi.fn(),
  remove: vi.fn()
}

describe("BridgePanel", () => {
  const writeText = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps a token out of the page until the config is revealed", () => {
    render(<BridgePanel plan={plan} connecting={false} onConnect={vi.fn()} />)

    expect(document.body.textContent).not.toContain(TOKEN)

    const reveal = screen.getByRole("button", {
      name: "settings.connectors.bridge.reveal_config"
    })
    expect(reveal).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(reveal)

    expect(document.body.textContent).toContain(TOKEN)
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.connectors.bridge.hide_config"
      })
    )
    expect(document.body.textContent).not.toContain(TOKEN)
  })

  it("copies and downloads the full config while it stays hidden", async () => {
    const blobs: Blob[] = []
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob)
      return "blob:config"
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined
    )
    render(<BridgePanel plan={plan} connecting={false} onConnect={vi.fn()} />)

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", {
          name: "settings.connectors.bridge.copy_config"
        })
      )
    })
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(TOKEN))

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.connectors.bridge.download"
      })
    )
    expect(blobs).toHaveLength(1)
    expect(await blobs[0].text()).toContain(TOKEN)
    expect(document.body.textContent).not.toContain(TOKEN)
  })
})
