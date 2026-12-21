import { render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ShortcutsSettings } from "@/options/components/shortcuts-settings"

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
const originalChrome = globalThis.chrome

afterEach(() => {
  globalThis.chrome = originalChrome
  vi.restoreAllMocks()
})

describe("ShortcutsSettings", () => {
  it.each([
    ["Chrome", CHROME_UA, "chrome://extensions/shortcuts"],
    ["Edge", `${CHROME_UA} Edg/140.0.0.0`, "edge://extensions/shortcuts"],
    [
      "Firefox",
      "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
      "about:addons"
    ]
  ])("shows %s its own browser shortcuts address", (_name, userAgent, url) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
    globalThis.chrome = {
      declarativeNetRequest: { updateDynamicRules: vi.fn() }
    } as unknown as typeof chrome

    render(<ShortcutsSettings />)

    expect(screen.getByText(url)).toBeInTheDocument()
  })
})
