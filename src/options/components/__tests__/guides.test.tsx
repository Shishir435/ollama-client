import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { GUIDES, SOCIAL_LINKS } from "@/lib/constants-ui"
import { Guides } from "../guides"
import HelpSettingsTab from "../tabs/help-settings-tab"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

describe("Guides", () => {
  it("keeps all Help destinations and the prefilled issue draft", () => {
    render(<HelpSettingsTab />)
    const links = screen.getAllByRole("link") as HTMLAnchorElement[]
    const urls = links.map((link) => new URL(link.href))
    const expected = new Set(
      [...GUIDES, ...SOCIAL_LINKS].map((item) => item.href)
    )
    expected.add("https://www.producthunt.com/products/ollama-client")
    expect(urls.map((url) => url.origin + url.pathname).sort()).toEqual(
      [...expected].sort()
    )
    expect(
      urls
        .find((url) => url.pathname.endsWith("/issues/new"))
        ?.searchParams.get("body")
    ).toContain("What happened?")
    for (const link of links) {
      expect(link.target).toBe("_blank")
      expect(link.rel).toContain("noreferrer")
    }
  })
  it("names every external link after its guide", () => {
    render(<Guides />)
    for (const guide of GUIDES) {
      expect(
        screen.getByRole("link", { name: guide.labelKey })
      ).toHaveAttribute("target", "_blank")
    }
  })
})
