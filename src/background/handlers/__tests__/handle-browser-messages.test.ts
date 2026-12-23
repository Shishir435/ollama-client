import { expect, it, vi } from "vitest"

const query = vi.hoisted(() => vi.fn())
vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: { getURL: (path: string) => `chrome-extension://x/${path}` },
    tabs: { query }
  }
}))

import { handleOpenTabs } from "../handle-browser-messages"

it("does not offer the chat's own tab as a page to add", async () => {
  const page = { id: 1, url: "https://example.com/" }
  query.mockResolvedValue([
    page,
    { id: 2, url: "chrome-extension://x/sidepanel.html?view=tab#chat=a" }
  ])
  const response = vi.fn()

  handleOpenTabs(response)

  await vi.waitFor(() =>
    expect(response).toHaveBeenCalledWith({ success: true, tabs: [page] })
  )
})
