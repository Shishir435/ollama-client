import type { BrowserContext, Page } from "@playwright/test"
import { expect, test } from "../../fixtures/extension"
import {
  answered,
  ask,
  type FakeChatServer,
  lastPromptText,
  lastUserContent,
  openConfiguredPanel,
  startFakeChatServer,
  toggleTab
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

/** The page as one the user summarized, which is how a chat first uses it. */
const summarizePage = async (
  context: BrowserContext,
  panel: Page,
  server: FakeChatServer
): Promise<Page> => {
  const starter = panel.getByRole("button", { name: "Summarize this page" })
  await expect(starter).toBeVisible()
  const tab = await context.newPage()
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
  return tab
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
      const tab = await summarizePage(extension.context, panel, server)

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

test("@critical a model without tools gets the open page until it is kept out", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    capabilities: ["completion"],
    pages: { "/pelicans": PELICANS }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    /** The panel stays behind, so the page is the active tab as beside a panel. */
    const tab = await extension.context.newPage()
    await tab.goto(`${server.origin}/pelicans`)
    await tab.bringToFront()
    const note = panel.getByText("Pelican field notes")
    await expect(note).toBeVisible()

    await ask(panel, server, "Who founded the ringing station?")
    const prompt = lastUserContent(server.chats)
    expect(prompt).toContain("the web page open beside this chat")
    expect(prompt).toContain("Marta Oyelaran")
    expect(prompt).toContain("Otherwise ignore them and answer normally.")

    await panel
      .getByRole("button", { name: "Don't read pages in this chat" })
      .dispatchEvent("click")
    await expect(note).toBeHidden()
    await ask(panel, server, "What do they eat?")
    expect(lastUserContent(server.chats)).toBe("What do they eat?")
  } finally {
    await server.close()
  }
})

test("@critical a page sent with the message is not read again for the model", async ({
  extension
}) => {
  /** Asks for the tab first, then once more for a fresh copy, then answers. */
  const calls = [{}, { force: true }]
  const server = await startFakeChatServer({
    model: MODEL,
    capabilities: ["completion", "tools"],
    pages: { "/pelicans": PELICANS },
    onChat: (chat, response) => {
      const results = chat.messages?.filter(({ role }) => role === "tool") ?? []
      const args = calls[results.length]
      if (!args) return false
      response.end(
        `${JSON.stringify({
          model: MODEL,
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ function: { name: "current_tab", arguments: args } }]
          },
          done: true
        })}\n`
      )
      return true
    }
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
    await starter.dispatchEvent("click")
    await expect(
      panel.getByTitle("Pelican field notes", { exact: true })
    ).toBeVisible()
    /** Only another read of the page can see this. */
    await tab.evaluate(() => {
      const added = document.createElement("p")
      added.textContent =
        "The warden added this line about the herons after the first read."
      document.querySelector("article")?.append(added)
    })
    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("Summarize this page")
    await composer.dispatchEvent("keydown", { key: "Enter" })
    await expect(panel.getByText("Noted.")).toBeVisible({ timeout: 30_000 })

    const [attached, refreshed] = (server.chats.at(-1)?.messages ?? [])
      .filter(({ role }) => role === "tool")
      .map(({ content }) => content ?? "")
    expect(attached).toContain("a warden checks the beach for tar")
    expect(attached).not.toContain("about the herons")
    expect(refreshed).toContain("about the herons")
  } finally {
    await server.close()
  }
})

const FOUNDER = "Who founded the ringing station, and when?"

test("@critical an unticked page is left alone until it is used again", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/pelicans": PELICANS }
  })
  /** Asked before the chat has loaded, a question would have no earlier pages. */
  const reopen = async (panel: Page) => {
    await panel.reload()
    await expect(panel.getByText("Noted.").last()).toBeVisible()
  }
  try {
    const tab = await extension.context.newPage()
    await tab.goto(`${server.origin}/pelicans`)
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await toggleTab(panel, "Pelican field notes")
    await ask(panel, server, "What do pelicans eat?")
    expect(lastUserContent(server.chats)).toContain("mullet and anchovies")

    await toggleTab(panel, "Pelican field notes")
    await ask(panel, server, FOUNDER)
    expect(lastPromptText(server.chats)).not.toContain("<doc")
    await reopen(panel)
    await ask(panel, server, FOUNDER)
    expect(lastPromptText(server.chats)).not.toContain("<doc")
    expect(lastPromptText(server.chats)).not.toContain("Oyelaran")

    await toggleTab(panel, "Pelican field notes")
    await ask(panel, server, "How long do the parents keep the eggs warm?")
    /** The page is where the model read it first, and only there. */
    const pagesSent = () =>
      lastPromptText(server.chats).split("mullet and anchovies").length - 1
    expect(lastPromptText(server.chats)).toContain("thirty days")
    expect(pagesSent()).toBe(1)
    /** A reopened panel has nothing ticked, which is not the user's untick. */
    await reopen(panel)
    await ask(panel, server, FOUNDER)
    expect(lastPromptText(server.chats)).toContain("Marta Oyelaran")
  } finally {
    await server.close()
  }
})

test("@critical a follow-up can be answered again after its page changed or closed", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/pelicans": PELICANS }
  })
  const regenerate = async (panel: Page) => {
    await answered(panel, server, () =>
      panel
        .getByRole("button", { name: "Regenerate", exact: true })
        .last()
        .click()
    )
    expect(lastUserContent(server.chats)).toContain(FOUNDER)
  }
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const tab = await summarizePage(extension.context, panel, server)
    await ask(panel, server, FOUNDER)
    expect(lastUserContent(server.chats)).toContain("founded in 1987")

    await tab.evaluate(() => {
      const note = document.querySelector("#p3")
      if (note) note.textContent = note.textContent.replace("1987", "1991")
    })
    await regenerate(panel)
    expect(lastUserContent(server.chats)).toContain("founded in 1991")

    await tab.close()
    await regenerate(panel)
    expect(lastPromptText(server.chats)).not.toContain("<doc")
  } finally {
    await server.close()
  }
})

test("@critical a temporary chat reads its page again, also after it is kept", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/pelicans": PELICANS }
  })
  try {
    const tab = await extension.context.newPage()
    await tab.goto(`${server.origin}/pelicans`)
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const press = (name: string) =>
      panel.getByRole("button", { name, exact: true }).click()
    await press("New temporary chat")
    await toggleTab(panel, "Pelican field notes")
    await ask(panel, server, "What do pelicans eat?")
    expect(lastUserContent(server.chats)).toContain("mullet and anchovies")

    /** A reopened chat has nothing ticked, and neither does a kept one. */
    await press("Keep this chat")
    await expect(
      panel.getByRole("button", { name: "Keep this chat" })
    ).toHaveCount(0)
    await panel.reload()
    await expect(panel.getByText("Noted.").last()).toBeVisible()
    await ask(panel, server, FOUNDER)
    const prompt = lastUserContent(server.chats)
    expect(prompt).toContain("pages used earlier in this chat")
    expect(prompt).toContain("Marta Oyelaran")

    await toggleTab(panel, "Pelican field notes")
    await toggleTab(panel, "Pelican field notes")
    await ask(panel, server, FOUNDER)
    expect(lastPromptText(server.chats)).not.toContain("<doc")
  } finally {
    await server.close()
  }
})

const HEADLINES = Array.from(
  { length: 14 },
  (_, index) => `Harbour story number ${index + 1} from the northern quay`
)
/** A front page: extractors keep the one story that looks like an article. */
const FRONT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Harbour news</title></head>
<body><nav><a href="/">Site menu entry</a></nav><main>
<article><h2>Editor's choice</h2><p>${"The harbour council met again on Tuesday to weigh the new breakwater. ".repeat(4)}</p></article>
${HEADLINES.map((title, index) => `<div class="card"><h3><a href="/s/${index}">${title}</a></h3><span>${index + 2} hours ago</span></div>`).join("\n")}
<harbour-weather></harbour-weather>
<script>window.made = 0; customElements.define("harbour-weather", class extends HTMLElement { constructor() { super(); window.made++; this.attachShadow({ mode: "open" }).innerHTML = "<p>Wind from the east, 12 knots</p>" } })</script>
<div style="display:none">Unseen offer from a hidden panel</div>
</main><footer>Legal notice of the harbour site</footer></body></html>`

/** A story with other stories under it. */
const STORY = `<!doctype html><html><head><meta charset="utf-8"><meta property="og:type" content="article"><title>Breakwater approved</title></head>
<body><main><article><h1>Breakwater approved</h1>${["council", "harbour master", "fishing fleet", "ferry company"].map((who) => `<p>${`The ${who} spoke for the new breakwater on Tuesday evening and asked for work to begin before the winter storms arrive. `.repeat(3)}</p>`).join("\n")}</article>
<section>${HEADLINES.map((title, index) => `<div class="card"><h3><a href="/s/${index}">${title}</a></h3><span>${index + 2} hours ago</span></div>`).join("\n")}</section></main></body></html>`

test("@critical an article is called one, and the rest of its page is a click away", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/story": STORY }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const tab = await extension.context.newPage()
    await tab.goto(`${server.origin}/story`)
    await panel.bringToFront()
    await panel.setViewportSize({ width: 320, height: 720 })
    await toggleTab(panel, "Breakwater approved")

    const chips = panel.getByRole("list", { name: "Tabs for the next message" })
    await expect(chips.getByText("Article only")).toBeVisible()
    await chips
      .getByRole("button", { name: "View content of Breakwater approved" })
      .click()
    const sheet = panel.getByRole("dialog")
    await expect(sheet.getByText(/^The article only: \d+%/)).toBeVisible()
    await expect(sheet).not.toContainText(HEADLINES[13])
    await sheet.getByRole("button", { name: "Read the whole page" }).click()
    await expect(sheet).toContainText(HEADLINES[13])
    await panel.keyboard.press("Escape")
    await expect(chips.getByText("Article only")).toBeHidden()
  } finally {
    await server.close()
  }
})

test("@critical a front page is sent whole, and the user can see and change what is sent", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/news": FRONT_PAGE, "/pelicans": PELICANS }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const tab = await extension.context.newPage()
    await tab.goto(`${server.origin}/news`)
    await panel.bringToFront()
    await toggleTab(panel, "Harbour news")

    await panel
      .getByRole("list", { name: "Tabs for the next message" })
      .getByRole("button", { name: "View content of Harbour news" })
      .click()
    const sheet = panel.getByRole("dialog")
    await expect(
      sheet.getByText("The whole page, without menus and footer.")
    ).toBeVisible()
    await expect(sheet).toContainText(HEADLINES[13])
    /** Drawn by a component, whose code reading the page must not run again. */
    await expect(sheet).toContainText("Wind from the east, 12 knots")
    expect(await tab.evaluate("window.made")).toBe(1)
    await expect(sheet).not.toContainText("Site menu entry")
    await expect(sheet).not.toContainText("Unseen offer")

    await sheet.getByRole("button", { name: "Read the main text only" }).click()
    await expect(sheet.getByText(/^Main text only: \d+%/)).toBeVisible()
    await sheet.getByRole("button", { name: "Read the whole page" }).click()
    await expect(
      sheet.getByText("The whole page, without menus and footer.")
    ).toBeVisible()
    await panel.keyboard.press("Escape")

    await ask(panel, server, "Which stories are on this page?")
    const prompt = lastPromptText(server.chats)
    for (const headline of HEADLINES) expect(prompt).toContain(headline)
    expect(prompt).not.toContain("Unseen offer")
  } finally {
    await server.close()
  }
})
