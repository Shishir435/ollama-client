import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { loadConnectors } from "@/features/connectors/hooks/connector-commands"
import { DataDestinationsCard } from "../data-destinations-card"

vi.mock("@/features/connectors/hooks/connector-commands", () => ({
  loadConnectors: vi.fn()
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({ enabledProviders: [] })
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
