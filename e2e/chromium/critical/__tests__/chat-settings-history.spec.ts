import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/**
 * The change history crosses three contexts: a page writes the setting, the
 * background records it in IndexedDB, and Overview reads it back live. Only a
 * real extension proves the hand-offs, and that Undo restores the old value.
 */
test("@critical a changed setting shows on Overview with a working Undo", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: "fixture-chat" })
  try {
    const page = await extension.context.newPage()
    await openConfiguredPanel(page, extension.extensionId, {
      origin: server.origin,
      model: "fixture-chat",
      /** Overview lists every changed setting, so nothing may be changed yet. */
      defaultPageWaits: true
    })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`chrome-extension://${extension.extensionId}/options.html`)
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible()
    await page.evaluate(() =>
      chrome.storage.sync.set({
        "chat-grounded-only-mode": JSON.stringify(true)
      })
    )
    const undo = page.getByRole("button", { name: /^Undo the change to / })
    await expect(undo).toBeVisible({ timeout: 15_000 })
    await undo.click()
    await expect
      .poll(() =>
        page.evaluate(async () =>
          JSON.parse(
            ((await chrome.storage.sync.get("chat-grounded-only-mode"))[
              "chat-grounded-only-mode"
            ] as string) ?? "null"
          )
        )
      )
      .toBe(false)
  } finally {
    await server.close()
  }
})

test("@critical settings keep the page and query on resize and the theme on reload", async ({
  extension
}) => {
  const page = await extension.context.newPage()
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto(
    `chrome-extension://${extension.extensionId}/options.html?tab=browser`
  )
  const search = page.getByRole("combobox", { name: /Search settings/ })
  await search.fill("temperature")
  await page.setViewportSize({ width: 320, height: 720 })
  await expect(search).toHaveValue("temperature")
  await search.press("Escape")
  const picker = page.getByRole("combobox", { name: "Settings sections" })
  await expect(picker).toBeInViewport({ ratio: 1 })
  await expect(picker).toHaveValue("browser")
  await picker.selectOption("general")
  await expect(page).toHaveURL(/tab=general/)
  const toggle = page
    .getByRole("banner")
    .getByRole("button", { name: "Toggle theme" })
  await toggle.click()
  const dark = page.getByRole("menuitemradio", { name: "Dark" })
  await dark.click()
  await expect(page.locator("html")).toHaveClass(/dark/)
  await page.reload()
  await toggle.click()
  await expect(dark).toBeChecked()
})

test("@critical settings links reach the active model and knowledge set without another click", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: "fixture-chat" })
  try {
    const page = await extension.context.newPage()
    await openConfiguredPanel(page, extension.extensionId, {
      origin: server.origin,
      model: "fixture-chat"
    })
    await page.locator("#chat-input-textarea").waitFor()
    const options = `chrome-extension://${extension.extensionId}/options.html`
    await page.goto(
      `${options}?tab=privacy&focus=model-tools-override-nonnative-fallback`
    )
    const fallback = page.getByRole("switch", { name: /Prompt-based tools/ })
    await expect(fallback).toBeInViewport()
    await expect(fallback).toBeFocused()
    await expect(fallback).not.toBeChecked()
    await expect(
      page.locator(
        '[data-settings-focus-id="model-tools-per-model"] [data-slot="select-value"]'
      )
    ).toHaveText("fixture-chat (Fixture Ollama)")
    await page.goto(`${options}?tab=knowledge&focus=active-knowledge-set`)
    await expect(page.locator("#active-knowledge-set-select")).toBeFocused()
    await page.goto(`${options}?tab=knowledge&focus=cleanup-days-old`)
    await page.getByRole("switch", { name: "Auto cleanup" }).click()
    const days = page.locator("#cleanupDaysOld")
    await expect(days).toBeFocused()
    await page.reload()
    await expect(days).toBeFocused()
    await expect(days).toBeInViewport({ ratio: 1 })
  } finally {
    await server.close()
  }
})
