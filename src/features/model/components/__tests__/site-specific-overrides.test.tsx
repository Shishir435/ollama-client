import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { SiteSpecificOverrides } from "@/features/model/components/site-specific-overrides"
import { DEFAULT_CONTENT_EXTRACTION_CONFIG } from "@/lib/constants"
import type { ContentExtractionConfig } from "@/types"

vi.mock("react-i18next", () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
  useTranslation: () => ({ t: (key: string) => key })
}))

const makeConfig = (): ContentExtractionConfig => ({
  ...DEFAULT_CONTENT_EXTRACTION_CONFIG,
  siteOverrides: {
    "docs.example.com": {
      scrollStrategy: "smart",
      scrollDepth: 0.8
    }
  }
})

describe("SiteSpecificOverrides", () => {
  const handlers = {
    onAddSiteOverride: vi.fn(),
    onRemoveSiteOverride: vi.fn(),
    onUpdateSiteOverride: vi.fn(),
    onUpdateSiteProfile: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("shows context profile controls alongside extraction controls", async () => {
    render(
      <SiteSpecificOverrides
        config={makeConfig()}
        perSiteProfiles={[
          {
            id: "docs",
            name: "Docs",
            pattern: "docs.example.com",
            enabled: true,
            tabContext: "always",
            groundedOnly: "never"
          }
        ]}
        {...handlers}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: /docs.example.com/ }))
    await screen.findByRole("dialog")
    fireEvent.click(
      screen.getByRole("button", { name: "settings.content_extraction.title" })
    )
    expect(
      screen.getByText("model.site_overrides.scroll_strategy_label")
    ).toBeInTheDocument()
    /** "smart" follows the page, so it has no depth to choose. */
    expect(
      screen.queryByText("model.site_overrides.scroll_depth_label")
    ).not.toBeInTheDocument()
    expect(
      screen.getByText("settings.permissions.siteProfiles.fields.tabContext")
    ).toBeInTheDocument()
    expect(
      screen.getByText("settings.permissions.siteProfiles.fields.groundedOnly")
    ).toBeInTheDocument()
  })

  it("keeps disabled and profile-only rules visible without activating them", async () => {
    render(
      <SiteSpecificOverrides
        config={makeConfig()}
        perSiteProfiles={[
          {
            id: "mail",
            name: "Mail",
            pattern: "mail.example.com",
            enabled: false,
            tabContext: "always",
            groundedOnly: "always"
          }
        ]}
        {...handlers}
      />
    )
    fireEvent.click(
      screen.getByRole("button", {
        name: /mail.example.com.*common.toggle.off/
      })
    )
    const enabled = await screen.findByRole("switch", {
      name: /siteProfiles.fields.enabled/
    })
    expect(enabled).toHaveAttribute("aria-checked", "false")
    fireEvent.click(enabled)
    expect(handlers.onUpdateSiteProfile).toHaveBeenCalledWith(
      "mail.example.com",
      { enabled: true }
    )
  })

  it("requires confirmation before removing a site rule", async () => {
    render(
      <SiteSpecificOverrides
        config={makeConfig()}
        perSiteProfiles={[]}
        {...handlers}
      />
    )
    fireEvent.click(
      screen.getByRole("button", { name: "model.site_overrides.remove_site" })
    )
    await screen.findByRole("alertdialog")
    expect(handlers.onRemoveSiteOverride).not.toHaveBeenCalled()
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.permissions.siteProfiles.actions.delete"
      })
    )
    expect(handlers.onRemoveSiteOverride).toHaveBeenCalledWith(
      "docs.example.com"
    )
  })

  it.each([
    "mail.example.com",
    "*.example.com",
    "example.com/private/*",
    "^https://news[.]example[.]org/.*"
  ])("adds a site rule for %s", (pattern) => {
    render(
      <SiteSpecificOverrides
        config={{ ...makeConfig(), siteOverrides: {} }}
        perSiteProfiles={[]}
        {...handlers}
      />
    )

    fireEvent.change(
      screen.getByPlaceholderText("model.site_overrides.pattern_placeholder"),
      {
        target: { value: pattern }
      }
    )
    fireEvent.click(
      screen.getByRole("button", { name: /model.site_overrides.add_button/ })
    )

    expect(handlers.onAddSiteOverride).toHaveBeenCalledWith(pattern)
  })
})
