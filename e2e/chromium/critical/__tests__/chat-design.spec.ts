import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

test("@critical narrow chat keeps model selection, messages and the provider editor reachable", async ({
  extension
}) => {
  const model = "fixture-chat-with-a-very-long-name:latest"
  const server = await startFakeChatServer({
    model,
    reply: "The model can read this paragraph.\n\nHere is the second paragraph."
  })
  try {
    const page = await extension.context.newPage()
    await page.setViewportSize({ width: 320, height: 640 })
    await openConfiguredPanel(page, extension.extensionId, {
      origin: server.origin,
      model
    })
    const input = page.locator("#chat-input-textarea")
    const picker = page.getByRole("button", { name: /^Change model/ })
    await expect(
      page.getByRole("button", { name: "Summarize this page" })
    ).toBeVisible()
    await expect(picker).toBeInViewport({ ratio: 1 })
    await picker.click()
    await expect(page.getByTestId("provider-rail-scroll")).toBeInViewport()
    await page.keyboard.press("Escape")
    await input.fill("Can you explain this paragraph in simple terms?")
    await input.press("Enter")
    await expect(
      page.getByText("Here is the second paragraph.")
    ).toBeInViewport()
    await expect(input).toBeInViewport({ ratio: 1 })
    const options = `chrome-extension://${extension.extensionId}/options.html`
    await page.goto(`${options}?tab=models`)
    const provider = page.getByRole("button", { name: /^Fixture Ollama/ })
    await expect(provider).toHaveAttribute("aria-expanded", "false")
    await provider.click()
    const url = page.locator("#provider-base-url-input")
    await expect(url).toHaveValue(server.origin)
    await expect(url).toBeInViewport({ ratio: 1 })
    await url.fill(server.origin + "/draft")
    /** An unsaved draft keeps the row open so Save and Discard stay reachable. */
    await provider.click()
    await expect(provider).toHaveAttribute("aria-expanded", "true")
    await expect(url).toHaveValue(server.origin + "/draft")
    await page.setViewportSize({ width: 1200, height: 850 })
    await page.getByRole("button", { name: "Discard", exact: true }).click()
    await page.goto(`${options}?tab=privacy&focus=permissions-host`)
    await expect(
      page.getByRole("button", { name: /Allow page access/ })
    ).toBeFocused()
    await page.goto(`${options}?tab=general`)
    const help = page.getByRole("button", {
      name: /Help .* Interface language/
    })
    await help.click()
    await expect(page.getByText(/Translations are AI-generated/)).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(help).toBeFocused()
    await page.locator("#language-select").click()
    await expect(page.getByRole("option", { name: /Deutsch/ })).toBeVisible()
  } finally {
    await server.close()
  }
})
