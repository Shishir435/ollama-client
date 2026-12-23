import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { Page } from "@playwright/test"
import JSZip from "jszip"
import { type ExtensionSession, expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

const MODEL = "fixture-chat"
const REPLY = "Mist the leaves too."

const fixture = (name: string): Buffer =>
  readFileSync(resolve(__dirname, "../../fixtures/chat-exports", name))

const openImport = async (extension: ExtensionSession): Promise<Page> => {
  const options = await extension.context.newPage()
  await options.goto(
    `chrome-extension://${extension.extensionId}/options.html?tab=privacy&focus=data-migration-import`
  )
  return options
}

/** The names say nothing useful, so only the content can decide the format. */
const pickFile = async (options: Page, buffer: Buffer) => {
  const picker = options.waitForEvent("filechooser")
  await options.getByRole("button", { name: "Import file" }).click()
  await (
    await picker
  ).setFiles({ name: "download", mimeType: "application/octet-stream", buffer })
}

const expectCounts = async (options: Page, rows: Record<string, number>) => {
  const counts = options.getByTestId("chat-import-counts")
  for (const [label, value] of Object.entries(rows))
    await expect(
      counts.locator("div").filter({
        has: options.getByText(label, { exact: true })
      })
    ).toHaveText(`${label}${value}`)
}

const chatRow = (panel: Page, title: string) =>
  panel.getByRole("button", { name: new RegExp(`^More actions for ${title}`) })

test("@critical chats from Open WebUI and ChatGPT import once, open and continue", async ({
  extension
}, testInfo) => {
  test.setTimeout(120_000)
  const model = await startFakeChatServer({ model: MODEL, reply: REPLY })
  const shoot = (page: Page, name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
  const zip = new JSZip()
  zip.file("conversations-000.json", fixture("chatgpt-conversations.json"))
  zip.file("chat.html", "<html></html>")
  const chatgpt = await zip.generateAsync({ type: "nodebuffer" })
  const openWebUi = fixture("open-webui.json")
  const requested: string[] = []
  extension.context.on("request", (request) => requested.push(request.url()))

  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: model.origin,
      model: MODEL
    })
    await panel.locator("#chat-input-textarea").waitFor()

    const options = await openImport(extension)
    await pickFile(options, openWebUi)
    await expect(
      options.getByRole("alertdialog", {
        name: "Import chats from Open WebUI?"
      })
    ).toBeVisible()
    await expectCounts(options, {
      Chats: 2,
      Messages: 8,
      "Can't be imported": 1,
      "Damaged or cut off": 1,
      "Files and audio": 1
    })
    await shoot(options, "open-webui-review")
    await options.getByRole("button", { name: "Import chats" }).click()
    await expect(
      options.getByRole("alertdialog", { name: "Import finished" })
    ).toBeVisible()
    await options.getByRole("button", { name: "Close" }).click()

    await pickFile(options, chatgpt)
    await expect(
      options.getByRole("alertdialog", { name: "Import chats from ChatGPT?" })
    ).toBeVisible()
    await expectCounts(options, {
      Chats: 2,
      Messages: 7,
      "Not a chat": 1,
      Images: 1,
      "Tool calls": 1
    })
    await shoot(options, "chatgpt-review")
    await options.getByRole("button", { name: "Import chats" }).click()
    await expect(
      options.getByRole("alertdialog", { name: "Import finished" })
    ).toBeVisible()
    await shoot(options, "chatgpt-finished")
    await options.getByRole("button", { name: "Close" }).click()

    /** The panel was open all along and must learn about the new chats. */
    await panel.bringToFront()
    await panel.getByRole("button", { name: "Chat Sessions" }).click()
    for (const title of [
      "Growing basil indoors",
      "Knots for a hammock",
      "Fixing a squeaky door",
      "Names for a sailing boat"
    ])
      await expect(chatRow(panel, title)).toHaveCount(1)
    await shoot(panel, "session-list")

    /** Keyword search reaches the text of a chat that was never opened. */
    await panel.getByRole("searchbox").fill("bowline")
    await expect(panel.getByText("A bowline at the tree end.")).toBeVisible()
    await panel.getByRole("searchbox").fill("")

    await panel.getByText("Growing basil indoors").first().click()
    await expect(panel.getByText("Half as much as in summer.")).toBeVisible()
    await expect(panel.getByText("And how much water in winter?")).toBeVisible()
    await expect(panel.getByText("And water?", { exact: true })).toHaveCount(0)
    await expect(panel.getByText(/File not imported/)).toBeVisible()
    await shoot(panel, "imported-chat")

    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("Anything else?")
    await composer.press("Enter")
    await expect(panel.getByText(REPLY)).toBeVisible({ timeout: 30_000 })
    const sent = model.chats
      .at(-1)
      ?.messages?.filter(({ role }) => role !== "system")
      .map(({ content }) => content)
    expect(sent?.join("\n")).toContain("Half as much as in summer.")
    expect(sent?.join("\n")).not.toContain("And water?")
    expect(sent?.at(-1)).toContain("Anything else?")

    await panel.reload()
    await composer.waitFor()
    await expect(panel.getByText(REPLY)).toBeVisible()
    await expect(panel.getByText("Half as much as in summer.")).toBeVisible()
    await shoot(panel, "continued-after-reload")

    for (const file of [openWebUi, chatgpt]) {
      await options.bringToFront()
      await pickFile(options, file)
      await expect(
        options.getByRole("alertdialog", { name: "Nothing new to import" })
      ).toBeVisible()
      await expectCounts(options, { Chats: 0, "Already in your history": 2 })
      if (file === openWebUi) await shoot(options, "second-import")
      await options.getByRole("button", { name: "Close" }).click()
    }
    await panel.bringToFront()
    await panel.reload()
    await expect(panel.getByText(REPLY)).toHaveCount(1)
    await panel.getByRole("button", { name: "Chat Sessions" }).click()
    await expect(
      panel.getByRole("button", { name: /^More actions for / })
    ).toHaveCount(4)

    expect(
      requested.filter(
        (url) =>
          !url.startsWith(model.origin) &&
          !/^(chrome-extension|blob|data):/.test(url)
      )
    ).toEqual([])
  } finally {
    await model.close()
  }
})

test("a file that is no backup and no chat export is refused in plain words", async ({
  extension
}) => {
  const options = await openImport(extension)
  await pickFile(options, Buffer.from('{"name":"something else"}'))
  await expect(
    options.getByRole("alertdialog", { name: "Can't import this file" })
  ).toContainText("It is not a backup from this extension")
})
