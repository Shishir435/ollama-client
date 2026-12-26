import type { Page } from "@playwright/test"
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
 * Editing a sent message asks a new question that keeps what the message
 * brought. The scripted model only answers "Noted."; each test asserts on what
 * the extension actually sent it.
 */

const MODEL = "fixture-chat"

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Pelican field notes</title></head>
<body><main><article><h1>Pelican field notes</h1>
<p>The ringing station was founded in 1987 by the retired lighthouse keeper Marta Oyelaran. Volunteers catch young birds in soft nets, weigh them, and close a numbered steel ring around one leg.</p>
<p id="diet">Their diet is mostly small fish. A pelican scoops up mullet and anchovies in the pouch under its beak, tips its head to let the water out, and swallows the catch whole.</p>
</article></main></body></html>`

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

/** Edits the latest message that says `from`, and presses Send. */
const editAndSend = async (
  panel: Page,
  server: FakeChatServer,
  from: string,
  to: string
) => {
  await panel.getByText(from, { exact: true }).last().hover()
  await panel.getByRole("button", { name: "Edit", exact: true }).last().click()
  await answered(panel, server, async () => {
    const editor = panel.getByRole("textbox", { name: "Edit message" })
    await editor.fill(to)
    await panel.getByRole("button", { name: "Send", exact: true }).click()
  })
  expect(lastUserContent(server.chats)).toContain(to)
  expect(lastPromptText(server.chats)).not.toContain(from)
  await expect(panel.getByText(to, { exact: true })).toBeVisible()
}

test("@critical an edited message is answered in a plain chat", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await ask(panel, server, "Name a sea bird")
    await editAndSend(panel, server, "Name a sea bird", "Name a river fish")
    await ask(panel, server, "Name another one")
    await editAndSend(panel, server, "Name another one", "Where does it live?")
    expect(lastPromptText(server.chats)).toContain("Name a river fish")
    /** An edit can itself be answered again, and edited again. */
    await answered(panel, server, () =>
      panel
        .getByRole("button", { name: "Regenerate", exact: true })
        .last()
        .click()
    )
    await editAndSend(panel, server, "Where does it live?", "What does it eat?")
  } finally {
    await server.close()
  }
})

test("@critical an edited message keeps its file and image", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    capabilities: ["completion", "vision"]
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const choose = panel.waitForEvent("filechooser")
    await panel.getByRole("button", { name: "Ask about a file" }).click()
    await (
      await choose
    ).setFiles([
      {
        name: "invoice.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(
          "Invoice 88-204 from Larkspur Joinery. The oak staircase costs 7,310 euros and is due on 14 March."
        )
      },
      {
        name: "stairs.png",
        mimeType: "image/png",
        buffer: Buffer.from(PNG, "base64")
      }
    ])
    const staged = panel.getByRole("list", {
      name: "Attachments for this message"
    })
    await expect(staged).toContainText("invoice.txt")
    await expect(staged).toContainText("stairs.png")
    await ask(panel, server, "Who sent this invoice?")
    const images = () =>
      server.chats
        .at(-1)
        ?.messages?.flatMap((message) => message.images ?? []) ?? []
    expect(lastUserContent(server.chats)).toContain("Larkspur Joinery")
    expect(images()).toHaveLength(1)

    await editAndSend(
      panel,
      server,
      "Who sent this invoice?",
      "How much does the oak staircase cost?"
    )
    expect(lastUserContent(server.chats)).toContain("7,310 euros")
    expect(images()).toHaveLength(1)

    /** Read back from storage, where the edit is a message of its own. */
    await panel.reload()
    await expect(panel.getByText("invoice.txt")).toBeVisible()
    await expect(panel.getByRole("img", { name: "stairs.png" })).toBeVisible()
    await ask(panel, server, "When is the oak staircase due?")
    expect(lastUserContent(server.chats)).toContain("14 March")
    expect(images()).toHaveLength(1)
  } finally {
    await server.close()
  }
})

test("@critical an edited message goes on without a page that is gone", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/pelicans": PAGE }
  })
  try {
    const tab = await extension.context.newPage()
    await tab.goto(`${server.origin}/pelicans`)
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await toggleTab(panel, "Pelican field notes")
    await ask(panel, server, "Who founded the station?")
    expect(lastUserContent(server.chats)).toContain("Marta Oyelaran")

    await tab.evaluate(() => {
      const diet = document.querySelector("#diet")
      if (diet)
        diet.textContent = "Their diet is mostly squid, caught at night."
    })
    await editAndSend(
      panel,
      server,
      "Who founded the station?",
      "What is the diet of a pelican?"
    )
    expect(lastUserContent(server.chats)).toContain("mostly squid")

    await tab.close()
    await editAndSend(
      panel,
      server,
      "What is the diet of a pelican?",
      "What do pelicans weigh?"
    )
    expect(lastPromptText(server.chats)).not.toContain("<doc")
  } finally {
    await server.close()
  }
})
