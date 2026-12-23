import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures/extension"
import {
  type FakeChatServer,
  lastPromptText,
  lastUserContent,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/**
 * A question after "Summarize this page" is answered from the same page, as long
 * as its tab still shows it. The scripted model only answers "Noted."; the test
 * asserts on what the extension actually sent it.
 */

const MODEL = "fixture-chat"

const html = (title: string, paragraphs: string[]) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body><main><article><h1>${title}</h1>
${paragraphs.map((text, index) => `<p id="p${index}">${text}</p>`).join("\n")}
</article></main></body></html>`

const PELICANS = html("Pelican field notes", [
  "The pelicans crossed the estuary at dawn in long low lines. From the hide we could see the birds turn above the sandbar, settle on the water and drift with the tide. Most of the flock stayed close to the reeds, where the wind was weaker and the shallows were calm. By the time the sun had cleared the hills the whole colony was awake and calling.",
  "Their diet is mostly small fish. A pelican scoops up mullet and anchovies in the pouch under its beak, tips its head to let the water out, and swallows the catch whole. Adults eat close to two kilograms of fish a day, and they hunt together, driving a school of fish towards the shore before they all dive at once.",
  "Nesting begins in late winter. Each pair builds a rough platform of sticks and lays two chalky eggs, which both parents keep warm under their webbed feet for thirty days. The chicks hatch blind and without feathers, and they stay in the nest for about eleven weeks before their first flight.",
  "The ringing station was founded in 1987 by the retired lighthouse keeper Marta Oyelaran. Volunteers catch young birds in soft nets, weigh them, and close a numbered steel ring around one leg. A ring found later on another coast shows how far that bird has travelled since it left the estuary.",
  "Oil from passing ships is still the greatest danger. A spill in the northern channel coated ninety birds, and only half of them could be washed and released. Since then tankers have had to keep five miles from the sandbar, and a warden checks the beach for tar every morning."
])

const BANK = html("Account overview", [
  "The current balance of the pelican savings account is 48,215 euros. The ringing station receives a standing order from this account on the first day of each month, and its founder is named as the second account holder. Statements are sent by post twice a year."
])

const ask = async (panel: Page, server: FakeChatServer, question: string) => {
  const sent = server.chats.length
  const composer = panel.locator("#chat-input-textarea")
  await composer.fill(question)
  await composer.press("Enter")
  await expect
    .poll(() => server.chats.length, { timeout: 30_000 })
    .toBe(sent + 1)
  await expect(
    panel.getByRole("button", { name: "Stop generation" })
  ).toHaveCount(0)
  expect(lastUserContent(server.chats)).toContain(question)
}

for (const capabilities of [["completion"], ["completion", "tools"]]) {
  test(`@critical a follow-up reads the page again, with ${capabilities.join(" and ")}`, async ({
    extension
  }) => {
    const server = await startFakeChatServer({
      model: MODEL,
      capabilities,
      pages: { "/pelicans": PELICANS, "/bank": BANK }
    })
    try {
      const panel = await extension.context.newPage()
      await openConfiguredPanel(panel, extension.extensionId, {
        origin: server.origin,
        model: MODEL
      })
      const starter = panel.getByRole("button", { name: "Summarize this page" })
      await expect(starter).toBeVisible()
      const tab = await extension.context.newPage()
      await tab.goto(`${server.origin}/pelicans`)
      await tab.bringToFront()
      /** The fixture mounts the panel in a tab, so the page stays the active one. */
      await starter.dispatchEvent("click")
      await expect(
        panel.getByTitle("Pelican field notes", { exact: true })
      ).toBeVisible()
      await panel.bringToFront()
      await ask(panel, server, "Summarize this page")
      expect(lastPromptText(server.chats)).toContain("Marta Oyelaran")

      await ask(panel, server, "Who founded the ringing station, and when?")
      const prompt = lastUserContent(server.chats)
      expect(prompt).toContain("pages used earlier in this chat")
      expect(prompt).toContain("founded in 1987 by the retired lighthouse")
      expect(prompt).not.toContain("coated ninety birds")
      expect(Boolean(server.chats.at(-1)?.tools?.length)).toBe(
        capabilities.includes("tools")
      )
      /** Earlier questions stay as they were typed, so the page is there once. */
      expect(lastPromptText(server.chats).split("Marta Oyelaran")).toHaveLength(
        2
      )

      await ask(panel, server, "Translate your last answer into Spanish.")
      expect(lastPromptText(server.chats)).not.toContain("<doc")

      /** A jump to a heading is still the page; another address is not. */
      await tab.evaluate(() => {
        location.hash = "p2"
      })
      await ask(panel, server, "How long do the parents keep the eggs warm?")
      expect(lastUserContent(server.chats)).toContain("thirty days")

      await tab.goto(`${server.origin}/bank`)
      await ask(panel, server, "Who founded the pelican ringing station?")
      expect(lastPromptText(server.chats)).not.toContain("<doc")
      expect(JSON.stringify(server.chats)).not.toContain("48,215")

      await tab.close()
      await ask(panel, server, "What do pelicans eat?")
      expect(lastPromptText(server.chats)).not.toContain("<doc")
    } finally {
      await server.close()
    }
  })
}
