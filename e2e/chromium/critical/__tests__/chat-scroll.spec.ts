import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures/extension"
import {
  ask,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

const MODEL = "fixture-chat"
const ANSWER = Array.from(
  { length: 6 },
  (_, index) =>
    `Paragraph ${index} of the answer, long enough to take two lines of the panel.`
).join("\n\n")

const list = (panel: Page) => panel.locator("[aria-label=Conversation]")
/** How much of the chat is below what the user sees. */
const below = (panel: Page): Promise<number> =>
  list(panel).evaluate((element) =>
    Math.round(element.scrollHeight - element.scrollTop - element.clientHeight)
  )

test("@critical the chat follows each question, until the user scrolls away", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    /** The last answer is still being written when the search result opens. */
    reply: (chat) =>
      chat.messages?.at(-1)?.content?.includes("Eighth")
        ? Array(5).fill(ANSWER).join("\n\n")
        : ANSWER,
    /** The first five are only read once finished; the rest are acted on midway. */
    wordDelayMs: (chat) =>
      /First|Second|Third|Fourth|Fifth/.test(
        chat.messages?.at(-1)?.content ?? ""
      )
        ? 2
        : 15
  })
  try {
    const panel = await extension.context.newPage()
    await panel.setViewportSize({ width: 420, height: 720 })
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    for (const question of ["First", "Second", "Third", "Fourth"]) {
      await ask(panel, server, question)
      await expect.poll(() => below(panel)).toBeLessThan(40)
    }

    /** Asking from further up returns to the end. */
    await expect(async () => {
      await list(panel).evaluate((element) => {
        element.scrollTop = 0
      })
      /** The list settles for a moment after an answer ends. */
      await panel.waitForTimeout(250)
      expect(await below(panel)).toBeGreaterThan(400)
    }).toPass()
    await ask(panel, server, "Fifth")
    await expect.poll(() => below(panel)).toBeLessThan(40)

    const composer = panel.locator("#chat-input-textarea")
    const stop = panel.getByRole("button", { name: "Stop generation" })
    await composer.fill("Sixth")
    await composer.press("Enter")
    await expect(stop).toBeVisible()
    await list(panel).hover()
    await panel.waitForTimeout(300)
    await panel.mouse.wheel(0, -900)
    await expect(stop).toHaveCount(0)
    await expect.poll(() => below(panel)).toBeGreaterThan(400)

    /** The button returns to the end and to following. */
    await composer.fill("Seventh")
    await composer.press("Enter")
    await expect(stop).toBeVisible()
    await panel.waitForTimeout(300)
    await panel.mouse.wheel(0, -900)
    await panel.getByRole("button", { name: "Scroll to bottom" }).click()
    await expect(stop).toHaveCount(0)
    await expect.poll(() => below(panel)).toBeLessThan(40)

    /**
     * A search result opened during an answer stays in view. This one is next
     * to the answer, so the list goes on measuring the answer as it grows.
     */
    await composer.fill("Eighth")
    await composer.press("Enter")
    await expect(stop).toBeVisible()
    await panel.getByRole("button", { name: "Chat Sessions" }).click()
    await panel.getByRole("searchbox").fill("Eighth")
    await panel
      .getByRole("button", { name: /Open You message in First/ })
      .click()
    await expect(panel.getByRole("dialog")).toHaveCount(0)
    await expect(stop).toBeVisible()
    await expect(stop).toHaveCount(0, { timeout: 20_000 })
    await expect(
      list(panel).getByText("Eighth", { exact: true })
    ).toBeInViewport()
  } finally {
    await server.close()
  }
})
