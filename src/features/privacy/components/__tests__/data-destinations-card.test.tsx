import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { loadConnectors } from "@/features/connectors/hooks/connector-commands"
import { DataDestinationsCard } from "../data-destinations-card"

vi.mock("@/features/connectors/hooks/connector-commands", () => ({
  loadConnectors: vi.fn()
}))
vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: {
    call: vi.fn().mockResolvedValue({ embeddingDestinations: [] })
  }
}))
const providers = vi.hoisted(() => ({
  known: true,
  readFailed: false,
  refresh: vi.fn()
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({
    enabledProviders: [],
    providersKnown: providers.known,
    providersReadFailed: providers.readFailed,
    refresh: providers.refresh
  })
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

it("reports a failed connector read in Privacy and shows an empty list after retry succeeds", async () => {
  vi.mocked(loadConnectors)
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce([])
  render(<DataDestinationsCard />)

  const error = "settings.connectors.list_read_failed"
  expect(await screen.findByText(error)).toBeInTheDocument()
  const empty = "settings.privacy_spine.destinations.none"
  expect(screen.queryByText(empty)).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "settings.connectors.retry_list" })
  )
  expect(await screen.findByText(empty)).toBeInTheDocument()
  expect(screen.queryByText(error)).toBeNull()
})

it("says the provider list could not be read rather than that nothing leaves", async () => {
  providers.known = false
  providers.readFailed = true
  vi.mocked(loadConnectors).mockResolvedValue([])
  render(<DataDestinationsCard />)

  expect(
    await screen.findByText(
      "settings.privacy_spine.destinations.providers_read_failed"
    )
  ).toBeInTheDocument()
  expect(
    screen.queryByText("settings.privacy_spine.destinations.none")
  ).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "settings.connectors.retry_list" })
  )
  expect(providers.refresh).toHaveBeenCalled()
  providers.known = true
  providers.readFailed = false
})
