import { fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { type ProviderConfig, ProviderType } from "@/lib/providers/types"
import { ProviderList } from "../provider-list"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/features/model/hooks/use-provider-icons", () => ({
  useProviderIcons: () => ({})
}))

describe("ProviderList", () => {
  const defaults = { expanded: true, dirty: false, children: null }
  const providers: ProviderConfig[] = [
    {
      id: "ollama",
      name: "Ollama",
      type: ProviderType.OLLAMA,
      enabled: true
    },
    {
      id: "openai",
      name: "OpenAI",
      type: ProviderType.OPENAI,
      enabled: false
    }
  ]

  it("renders provider choices and selects a provider", () => {
    const onSelect = vi.fn()

    render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={onSelect}
        onAdd={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: /OpenAI/ }))

    expect(screen.getByText("Ollama")).toBeInTheDocument()
    expect(screen.getByText("OpenAI")).toBeInTheDocument()
    expect(onSelect).toHaveBeenCalledWith("openai")
  })

  it("folds turned-off providers once there are many, but not the one being edited", () => {
    const off = (id: string) => ({ ...providers[1], id, name: `Off ${id}` })
    const list = (count: number, selectedId = "ollama") => (
      <ProviderList
        {...defaults}
        providers={[
          providers[0],
          ...Array.from({ length: count }, (_, i) => off(`p${i}`))
        ]}
        selectedId={selectedId}
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )
    const rows = () => screen.queryAllByRole("button", { name: /^Off/ })
    const { rerender } = render(list(3))
    expect(rows()).toHaveLength(3)

    rerender(list(6))
    expect(rows()).toHaveLength(0)
    expect(screen.getByRole("button", { name: /^Ollama/ })).toBeVisible()

    rerender(list(6, "p2"))
    expect(rows()).toHaveLength(1)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.providers.show_off" })
    )
    expect(rows()).toHaveLength(6)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.providers.hide_off" })
    )
    expect(rows()).toHaveLength(1)
  })

  it("keeps what was typed in a turned-off provider when its row is closed", () => {
    const off = (id: string) => ({ ...providers[1], id, name: `Off ${id}` })
    const list = (expanded: boolean) => (
      <ProviderList
        {...defaults}
        expanded={expanded}
        providers={[providers[0], ...["a", "b", "c", "d", "e"].map(off)]}
        selectedId="b"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}>
        <input aria-label="model id" />
      </ProviderList>
    )
    const { rerender } = render(list(true))
    fireEvent.change(screen.getByLabelText("model id"), {
      target: { value: "half-typed" }
    })
    rerender(list(false))
    expect(screen.getByRole("button", { name: /^Off b/ })).toBeVisible()
    rerender(list(true))
    expect(screen.getByLabelText("model id")).toHaveValue("half-typed")
  })

  it("renders an add-provider button and fires onAdd", () => {
    const onAdd = vi.fn()
    render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={onAdd}
      />
    )

    const addProvider = screen.getByRole("button", {
      name: /settings.providers.add.button/
    })
    expect(
      within(addProvider).queryByText("settings.providers.beta_badge")
    ).toBeNull()
    fireEvent.click(addProvider)
    expect(onAdd).toHaveBeenCalled()
  })

  it("badges custom providers", () => {
    render(
      <ProviderList
        {...defaults}
        providers={[
          ...providers,
          {
            id: "custom:openai:abc123",
            name: "Home box",
            type: ProviderType.OPENAI,
            enabled: true
          }
        ]}
        selectedId="ollama"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )

    expect(screen.getByText("Home box")).toBeInTheDocument()
    expect(
      screen.getByText("settings.providers.add.custom_badge")
    ).toBeInTheDocument()
    const customProvider = screen.getByRole("button", { name: /Home box/ })
    expect(
      within(customProvider).queryByText("settings.providers.beta_badge")
    ).toBeNull()
  })

  it("does not show a saved endpoint's health on an untested draft", () => {
    const { container } = render(
      <ProviderList
        {...defaults}
        dirty
        providers={providers}
        selectedId="ollama"
        providerHealth={{
          ollama: { success: true, modelListSupported: true, lastChecked: 1 }
        }}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )
    expect(screen.getByText("settings.providers.unsaved")).toBeVisible()
    expect(container.querySelector(".text-status-success-text")).toBeNull()
  })

  it("keeps an open row with an unsaved draft from folding", () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <ProviderList
        {...defaults}
        dirty
        providers={providers}
        selectedId="ollama"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={onSelect}
        onAdd={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: /Ollama/ }))
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: /OpenAI/ }))
    expect(onSelect).toHaveBeenCalledWith("openai")
    rerender(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={onSelect}
        onAdd={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: /Ollama/ }))
    expect(onSelect).toHaveBeenCalledWith("ollama")
  })

  it("lets manual status override selected provider health", () => {
    const { container } = render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{
          ollama: {
            success: false,
            modelListSupported: true,
            lastChecked: 1
          }
        }}
        manualTestStatus={{ success: true, message: "manual ok" }}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )

    expect(
      container.querySelector(".text-status-success-text")
    ).toBeInTheDocument()
  })

  it("marks a catalog-less provider as model IDs only, not connected", () => {
    // Its model count comes from the ids the user declared, and the background
    // check never contacted it. A green dot would claim a round trip nobody
    // made — the settings header already says "model IDs only" here.
    const { container } = render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="openai"
        providerHealth={{
          ollama: {
            success: true,
            modelListSupported: false,
            lastChecked: 1
          }
        }}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )

    expect(
      container.querySelector(".text-status-success-text")
    ).not.toBeInTheDocument()
    expect(
      container.querySelector(".text-status-warning-text")
    ).toBeInTheDocument()
  })

  it("keeps an explicit test's verdict for a catalog-less provider", () => {
    // The test reached the chat endpoint, which the background check never
    // does, so it knows something the remembered catalog answer does not.
    const { container } = render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{
          ollama: {
            success: true,
            modelListSupported: false,
            lastChecked: 1
          }
        }}
        manualTestStatus={{ success: true, message: "manual ok" }}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )

    expect(
      container.querySelector(".text-status-success-text")
    ).toBeInTheDocument()
  })

  it("shows health and announces the expanded provider", () => {
    render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{
          ollama: { success: false } as never
        }}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )

    const ollama = screen.getByRole("button", { name: /Ollama/ })
    const openai = screen.getByRole("button", { name: /OpenAI/ })
    expect(ollama).toHaveAttribute("aria-expanded", "true")
    expect(ollama).toHaveAttribute("aria-controls", "provider-panel-ollama")
    expect(openai).toHaveAttribute("aria-expanded", "false")
    expect(
      within(ollama).getByText("settings.providers.connection_failed")
    ).toBeVisible()
    expect(
      within(openai).getByText("settings.providers.status_off")
    ).toBeVisible()
  })

  it("shows no beta badge and keeps the custom badge beside a long name", () => {
    render(
      <ProviderList
        {...defaults}
        providers={[
          {
            id: "custom:openai:abc123",
            name: "Ein sehr langer Anbietername für das Heimnetz",
            type: ProviderType.OPENAI,
            enabled: true
          }
        ]}
        selectedId="custom:openai:abc123"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
      />
    )

    const tile = screen.getByRole("button", { name: /Ein sehr langer/ })
    expect(within(tile).queryByText("settings.providers.beta_badge")).toBeNull()
    expect(
      within(tile).getByText("settings.providers.add.custom_badge")
    ).toBeInTheDocument()
    const name = within(tile).getByText(/Ein sehr langer/)
    expect(name).toHaveClass("truncate")
    expect(name).toHaveAttribute(
      "title",
      "Ein sehr langer Anbietername für das Heimnetz"
    )
  })

  it("moves focus between providers without changing the editor", () => {
    const onSelect = vi.fn()
    render(
      <ProviderList
        {...defaults}
        providers={providers}
        selectedId="ollama"
        providerHealth={{}}
        manualTestStatus={null}
        onSelect={onSelect}
        onAdd={vi.fn()}
      />
    )

    fireEvent.keyDown(screen.getByRole("button", { name: /Ollama/ }), {
      key: "ArrowRight"
    })
    expect(screen.getByRole("button", { name: /OpenAI/ })).toHaveFocus()
    expect(onSelect).not.toHaveBeenCalled()
  })
})
