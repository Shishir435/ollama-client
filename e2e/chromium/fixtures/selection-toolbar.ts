import { expect, type Page } from "@playwright/test"

export interface ToolbarPart {
  text: string
  box: { left: number; top: number; right: number; bottom: number }
  fontSize: string
  palette: string | null
  primary: string
  chatFontSize: string
}

/**
 * The toolbar on selected text, seen as the extension sees it. Its shadow root
 * is closed to the page, and so to the test's own locators.
 */
export const selectionToolbar = (extensionPage: Page, site: Page) => {
  const run = (selector: string, focus: boolean): Promise<ToolbarPart[]> =>
    extensionPage.evaluate(
      async ([url, selector, focus]) => {
        const tab = (await chrome.tabs.query({})).find((t) => t.url === url)
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab?.id as number },
          args: [{ selector, focus }],
          func: ({ selector, focus }) => {
            const host = document.querySelector("provider-selection-actions")
            const root = (host &&
              chrome.dom.openOrClosedShadowRoot(
                host as HTMLElement
              )) as ShadowRoot | null
            const parts = [
              ...(root?.querySelectorAll<HTMLElement>(selector) ?? [])
            ]
            if (focus) parts[0]?.focus()
            return parts.map((part) => {
              const { left, top, right, bottom } = part.getBoundingClientRect()
              const style = getComputedStyle(part)
              return {
                text: part.textContent ?? "",
                box: { left, top, right, bottom },
                fontSize: style.fontSize,
                palette: part.getAttribute("data-palette"),
                primary: style.getPropertyValue("--primary"),
                chatFontSize: style.getPropertyValue("--chat-font-size")
              }
            })
          }
        })
        return result as ToolbarPart[]
      },
      [site.url(), selector, focus] as const
    )

  return {
    all: (selector: string) => run(selector, false),
    focus: (selector: string) => run(selector, true),
    /** A real click, where the part is on screen. */
    click: async (selector: string, text: string) => {
      const find = async () =>
        (await run(selector, false)).find((part) => part.text === text)?.box
      await expect.poll(find, { timeout: 15_000 }).toBeDefined()
      const { left, right, top, bottom } = (await find()) as ToolbarPart["box"]
      await site.mouse.click((left + right) / 2, (top + bottom) / 2)
    }
  }
}
