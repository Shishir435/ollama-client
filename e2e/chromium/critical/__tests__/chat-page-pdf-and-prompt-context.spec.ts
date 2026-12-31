import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test } from "../../fixtures/extension"
import {
  lastPromptText,
  lastUserContent,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"
import { selectionToolbar } from "../../fixtures/selection-toolbar"

/**
 * Three ways a person puts text in front of the chat without typing it: a PDF
 * open in a browser tab, text selected on a page, and a saved prompt template.
 * The scripted model only answers "Noted."; each test asserts on what the
 * extension actually sent it.
 */

const MODEL = "fixture-chat"

const ARTICLE = `<!doctype html><html><head><meta charset="utf-8"><title>Pelican field notes</title></head>
<body><main><h1>Pelican field notes</h1>
<p id="passage">The pelicans crossed the estuary at dawn, forty strong.</p>
<p>A second paragraph that is not selected.</p></main></body></html>`

/** Selects one element's text the way a drag would, then lets the page notice. */
const selectText = async (
  page: import("@playwright/test").Page,
  selector: string
) => {
  await page.evaluate((target) => {
    const node = document.querySelector(target)
    if (!node) throw new Error(`no ${target}`)
    const range = document.createRange()
    range.selectNodeContents(node)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event("selectionchange"))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
  }, selector)
}

/** The tab row's title: the file name, or its address while the viewer loads. */
const pdfRow = (origin: string, file: string) =>
  new RegExp(
    `^(${new URL(origin).host.replace(/\./g, "\\.")}/files/)?${file.replace(".", "\\.")}$`
  )

/** Opens the composer's More sheet, where the tab list lives. */
const openTabList = (panel: import("@playwright/test").Page) =>
  panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()

/**
 * The selection toolbar is off for a new install. Turn it on the way a user
 * would, from the switch on the side panel's start screen.
 */
const turnOnSelectionToolbar = async (
  panel: import("@playwright/test").Page
): Promise<void> => {
  const toggle = panel.getByRole("switch", {
    name: "Show quick actions when I select text"
  })
  await toggle.click()
  await expect(toggle).toBeChecked()
}

test("@critical Summarize this page stages the article for a tool-less model", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/article": ARTICLE }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL,
      defaultPageWaits: true
    })
    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("How many pelicans were there?")
    const starter = panel.getByRole("button", { name: "Summarize this page" })
    await expect(starter).toBeVisible()
    const article = await extension.context.newPage()
    await article.goto(server.origin + "/article")
    await article.bringToFront()
    // The fixture mounts the side panel in a tab. Keep the article active
    // just as it would be when clicking the starter in the real side panel.
    await starter.dispatchEvent("click")
    await expect(
      panel.getByTitle("Pelican field notes", { exact: true })
    ).toBeVisible()
    await expect(composer).toHaveValue("How many pelicans were there?")
    /** The model may read the page ahead, never the question being typed. */
    await expect
      .poll(() => JSON.stringify(server.earlyReads.at(-1)))
      .toContain("forty strong")
    expect(JSON.stringify(server.earlyReads)).not.toContain("How many")
    expect(server.chats).toHaveLength(0)
    await panel.bringToFront()
    await composer.press("Enter")
    await expect(panel.getByText("Noted.")).toBeVisible({ timeout: 30_000 })
    expect(lastPromptText(server.chats)).toContain("forty strong")
    expect(lastUserContent(server.chats)).toContain(
      "How many pelicans were there?"
    )
  } finally {
    await server.close()
  }
})

test("@critical a PDF open in a tab is read as context, page by page", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const pdf = await extension.context.newPage()
    await pdf
      .goto(`${server.origin}/files/text.pdf`, { waitUntil: "commit" })
      .catch(() => {})
    await pdf.waitForTimeout(500)
    /** A backgrounded page cannot answer Playwright's rAF-based click checks. */
    await panel.bringToFront()

    await openTabList(panel)
    await panel
      .getByRole("button", {
        name: pdfRow(server.origin, "text.pdf")
      })
      .click()
    /** The row previews what was read, so its text appearing means the PDF was parsed. */
    await expect(
      panel.getByText("Quarterly pelican migration report")
    ).toBeVisible({ timeout: 30_000 })
    await panel.keyboard.press("Escape")

    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("what is this report about?")
    await composer.press("Enter")
    await expect(panel.getByText("Noted.")).toBeVisible({ timeout: 30_000 })

    const prompt = lastPromptText(server.chats)
    expect(prompt).toContain("Quarterly pelican migration report")
    expect(prompt).toContain("--- Page 2 ---")
    expect(prompt).toContain("Second page mentions the zephyr protocol")
  } finally {
    await server.close()
  }
})

test("@critical uploaded PDF citations resolve after a Chromium restart", async ({
  extension
}) => {
  const pdf = readFileSync(resolve(__dirname, "../../fixtures/pdf/text.pdf"))
  // Keep the byte offsets in the fixture's cross-reference table unchanged.
  const withProtocol = (protocol: string) =>
    Buffer.from(pdf.toString("latin1").replace("zephyr", protocol), "latin1")
  const server = await startFakeChatServer({
    model: MODEL,
    reply:
      "The revised report identifies the protocol [doc-4]. Unknown [doc-99]. Code: `[doc-4]`. [Reference](https://example.test/notes)"
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await panel.evaluate(async () => {
      await chrome.storage.sync.set({
        "embeddings-use-rag": JSON.stringify(false),
        "file-upload-config": JSON.stringify({
          maxFileSize: 20 * 1024 * 1024,
          autoEmbedFiles: false,
          showEmbeddingProgress: true,
          embeddingBatchSize: 3
        })
      })
    })
    await panel.reload()
    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("Compare these reports.")
    const choosing = panel.waitForEvent("filechooser")
    await panel.getByRole("button", { name: "Ask about a file" }).click()
    const picker = await choosing
    await picker.setFiles([
      {
        name: "Report.pdf",
        mimeType: "application/pdf",
        buffer: withProtocol("marble")
      },
      {
        name: "Report (1).pdf",
        mimeType: "application/pdf",
        buffer: withProtocol("cobalt")
      }
    ])
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue("Compare these reports.")
    await openTabList(panel)
    await expect(
      panel.getByRole("button", { name: "2 attachments" })
    ).toBeVisible({ timeout: 30_000 })
    await panel.keyboard.press("Escape")
    await composer.press("Enter")
    const citationName = "Source: Report (1).pdf"
    await expect(panel.getByText(/The revised report identifies/)).toBeVisible({
      timeout: 30_000
    })
    const modelInput = lastPromptText(server.chats)
    expect(modelInput).toContain('id="doc-2" source="Report.pdf" page="2"')
    expect(modelInput).toContain("marble protocol")
    expect(modelInput).toContain('id="doc-4" source="Report (1).pdf" page="2"')
    expect(modelInput).toContain("cobalt protocol")
    expect(modelInput).toContain("Cite document evidence as [doc-N].")
    await expect(
      panel.getByRole("button", { name: citationName })
    ).toBeVisible()

    await expect(
      panel.getByRole("button", { name: /^View \d+ sources$/ })
    ).toBeVisible()
    await extension.restart()
    const restored = await extension.context.newPage()
    await restored.goto(
      `chrome-extension://${extension.extensionId}/sidepanel.html`
    )
    await expect(restored.getByText(/Unknown \[doc-99\]/)).toBeVisible()
    await expect(
      restored.getByRole("button", { name: /^Source:/ })
    ).toHaveCount(1)
    await expect(
      restored.locator("code").filter({ hasText: "[doc-4]" })
    ).toBeVisible()
    await expect(
      restored.getByRole("link", { name: "Reference" })
    ).toHaveAttribute("href", "https://example.test/notes")
    await restored.getByRole("button", { name: citationName }).click()
    const sources = restored.getByRole("dialog", { name: "Sources" })
    const preview = sources.locator("[data-target-passage]")
    await expect(preview).toContainText("Page 2")
    await expect(preview).toContainText(
      "Second page mentions the cobalt protocol"
    )
    await expect(preview).not.toContainText("marble protocol")
    await restored.keyboard.press("Escape")

    await restored.getByRole("button", { name: /^View \d+ sources$/ }).click()
    for (const name of ["Report (1).pdf", "Report.pdf"])
      await expect(sources.getByText(name, { exact: true })).toBeVisible()
    await expect(preview).toHaveCount(0)
    expect(server.chats).toHaveLength(1)
  } finally {
    await server.close()
  }
})

test("@critical a PDF with no text layer says so instead of showing Ready", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const pdf = await extension.context.newPage()
    await pdf
      .goto(`${server.origin}/files/scanned.pdf`, { waitUntil: "commit" })
      .catch(() => {})
    await pdf.waitForTimeout(500)
    /** A backgrounded page cannot answer Playwright's rAF-based click checks. */
    await panel.bringToFront()

    await openTabList(panel)
    await panel
      .getByRole("button", {
        name: pdfRow(server.origin, "scanned.pdf")
      })
      .click()

    await expect(
      panel.getByText("This PDF has no selectable text (it may be scanned).", {
        exact: false
      })
    ).toBeVisible({ timeout: 30_000 })
  } finally {
    await server.close()
  }
})

test("@critical selected page text is added to the chat as a chip and sent as a quote", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/notes": ARTICLE }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await turnOnSelectionToolbar(panel)
    const page = await extension.context.newPage()
    await page.goto(`${server.origin}/notes?session=secret`)
    await page.bringToFront()

    await selectText(page, "#passage")
    await selectionToolbar(panel, page).click(
      ".sa-toolbar button",
      "Add to chat"
    )

    await panel.bringToFront()
    const chips = panel.getByRole("list", { name: "Selected page text" })
    await expect(chips).toContainText("The pelicans crossed the estuary")

    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("how many were there?")
    await composer.press("Enter")
    await expect(panel.getByText("Noted.")).toBeVisible({ timeout: 30_000 })

    const sent = lastUserContent(server.chats)
    expect(sent).toContain("> The pelicans crossed the estuary at dawn")
    expect(sent).toContain("Source: Pelican field notes")
    expect(sent).toContain(`${server.origin}/notes`)
    /** The address names the page; its query string never reaches the model. */
    expect(sent).not.toContain("session=secret")
    expect(sent).toContain("how many were there?")
    /** Sent once: the chip is spent. */
    await expect(chips).toHaveCount(0)
  } finally {
    await server.close()
  }
})

test("@critical a selection chip can be removed before sending", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: { "/notes": ARTICLE }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await turnOnSelectionToolbar(panel)
    const page = await extension.context.newPage()
    await page.goto(`${server.origin}/notes`)
    await page.bringToFront()
    await selectText(page, "#passage")
    await selectionToolbar(panel, page).click(
      ".sa-toolbar button",
      "Add to chat"
    )

    await panel.bringToFront()
    const chips = panel.getByRole("list", { name: "Selected page text" })
    await expect(chips).toBeVisible()
    await chips.getByRole("button", { name: /^Remove selected text/ }).click()
    await expect(chips).toHaveCount(0)

    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("hello")
    await composer.press("Enter")
    await expect(panel.getByText("Noted.")).toBeVisible({ timeout: 30_000 })
    expect(lastUserContent(server.chats)).not.toContain("pelicans")
  } finally {
    await server.close()
  }
})

test("@critical typing / in the composer inserts a prompt template", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const composer = panel.locator("#chat-input-textarea")
    await expect(composer).toHaveAttribute("placeholder", /type \/ for prompts/)

    await composer.click()
    await composer.pressSequentially("/summ")
    const menu = panel.getByRole("listbox", { name: "Prompt templates" })
    await expect(menu.getByRole("option")).toHaveCount(1)
    await expect(menu).toContainText("Summarize Content")

    await composer.press("Enter")
    await expect(composer).toHaveValue(/^Summarize the following content/)
    await expect(menu).toHaveCount(0)
    /** Choosing a template is not sending it. */
    expect(server.chats).toHaveLength(0)
  } finally {
    await server.close()
  }
})

test("@critical a saved prompt runs on the text selected in a page", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    pages: { "/sample": "<!doctype html><p>Herons nest in tall trees.</p>" }
  })
  try {
    const options = await extension.context.newPage()
    await openConfiguredPanel(options, extension.extensionId, {
      model,
      origin: server.origin
    })
    await options.evaluate(() =>
      chrome.storage.sync.set({
        "content-extraction-config": JSON.stringify({
          selectionActionsEnabled: true,
          selectionActionsMinChars: 3
        })
      })
    )
    await options.goto(
      `chrome-extension://${extension.extensionId}/options.html?tab=general&focus=prompt-templates`
    )
    const save = async (title: string, prompt: string) => {
      await options
        .getByRole("button", { name: "New template" })
        .first()
        .click()
      await options.getByLabel("Title", { exact: true }).fill(title)
      await options.getByLabel("User prompt", { exact: true }).fill(prompt)
      await options.getByRole("button", { name: "Create template" }).click()
      await expect(options.getByText(title).first()).toBeVisible()
    }
    await save("Quiz me on this", "Write a quiz about: {{selection}}")
    await save("Plan my day", "Plan my day")

    const site = await extension.context.newPage()
    await site.goto(`${server.origin}/sample`)
    await site.locator("p").click({ clickCount: 3 })
    const toolbar = selectionToolbar(options, site)
    const offered = async () =>
      (await toolbar.all(".sa-toolbar option")).map(({ text }) => text)
    await expect.poll(offered).toContain("Quiz me on this")
    /** It takes no selection, so it has nothing to do here. */
    expect(await offered()).not.toContain("Plan my day")
    await site.bringToFront()
    await toolbar.focus(".sa-toolbar select")
    /** The only entry with this letter, picked as it is typed. */
    await site.keyboard.press("q")
    await expect
      .poll(() => lastUserContent(server.chats))
      .toBe("Write a quiz about: Herons nest in tall trees.")
  } finally {
    await server.close()
  }
})
