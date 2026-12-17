import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/** Whether the page scrolls sideways, and the widest thing poking out of it. */
const horizontalOverflow = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement
    return {
      scrollWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
      clientWidth: root.clientWidth
    }
  })

const expectNoHorizontalOverflow = async (page: Page) => {
  const { scrollWidth, clientWidth } = await horizontalOverflow(page)
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
}

test("@critical narrow side panel keeps the header, workspace, composer and attachments inside the panel", async ({
  extension
}) => {
  const model = "fixture-chat-with-a-very-long-name:latest"
  const server = await startFakeChatServer({ model })
  try {
    const panel = await extension.context.newPage()
    await panel.setViewportSize({ width: 360, height: 680 })
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model
    })
    const button = (name: string) =>
      panel.getByRole("button", { name, exact: true })
    const input = panel.locator("#chat-input-textarea")
    await expect(input).toBeVisible()
    await expectNoHorizontalOverflow(panel)

    await button("Chat Sessions").click()
    await button("New workspace").click()
    await panel
      .getByLabel("Workspace name")
      .fill("A research workspace with a deliberately long name")
    await button("Save").click()
    await expect(
      panel.getByRole("combobox", { name: "Workspace", exact: true })
    ).toHaveValue(/.+/)
    await panel.keyboard.press("Escape")
    await expect(input).toBeVisible()

    const choose = panel.waitForEvent("filechooser")
    await button("Ask about a file").click()
    await (
      await choose
    ).setFiles(
      ["First", "Second"].map((name) => ({
        name: `${name}-attachment-with-a-name-that-keeps-going-and-going.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from("Some attached text.")
      }))
    )
    const chips = panel.getByRole("list", {
      name: "Attachments for this message"
    })
    await expect(chips).toBeVisible()

    await input.fill("A long question ".repeat(12))
    await expectNoHorizontalOverflow(panel)
    const viewport = panel.viewportSize()
    for (const part of [
      button("Chat Sessions"),
      panel.getByRole("button", { name: /^Change model/ }),
      chips,
      input
    ]) {
      const box = await part.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width)
    }
  } finally {
    await server.close()
  }
})

test("@critical narrow Settings Appearance tab has no horizontal overflow", async ({
  extension
}) => {
  const page = await extension.context.newPage()
  await page.setViewportSize({ width: 360, height: 680 })
  await page.goto(
    `chrome-extension://${extension.extensionId}/options.html?tab=appearance`
  )
  await expect(
    page.getByRole("radio", { name: "Zinc", exact: true })
  ).toBeChecked()
  await expectNoHorizontalOverflow(page)
})
