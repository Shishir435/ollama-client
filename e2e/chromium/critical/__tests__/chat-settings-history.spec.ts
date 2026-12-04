import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/**
 * The change history crosses three contexts: a page writes the setting, the
 * background records it in IndexedDB, and Status reads it back live. Only a
 * real extension proves the hand-offs, and that Undo restores the old value.
 */
test("@critical a changed setting shows on Status with a working Undo", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: "fixture-chat" })
  try {
    const page = await extension.context.newPage()
    await openConfiguredPanel(page, extension.extensionId, {
      origin: server.origin,
      model: "fixture-chat"
    })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`chrome-extension://${extension.extensionId}/options.html`)
    await expect(page.getByRole("heading", { name: "Status" })).toBeVisible()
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
