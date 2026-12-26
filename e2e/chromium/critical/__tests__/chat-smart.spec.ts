import { expect, test } from "../../fixtures/extension"
import {
  ask,
  lastPromptText,
  openConfiguredPanel,
  startFakeChatServer,
  toggleTab
} from "../../fixtures/fake-chat-server"

test("@critical context ring warns over capacity and compaction starts an editable draft", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    reply: "Fixture response."
  })
  try {
    const chat = await extension.context.newPage()
    await chat.setViewportSize({ width: 350, height: 680 })
    await openConfiguredPanel(chat, extension.extensionId, {
      model,
      origin: server.origin
    })
    const input = chat.locator("#chat-input-textarea")
    await input.fill("x".repeat(55000))
    const ring = input.locator("..").getByRole("button", { name: /^Context / })
    const arc = ring.locator("circle").last()
    await expect(ring).toHaveAccessibleName(/Over capacity/)
    await expect(arc).toHaveAttribute("stroke-dashoffset", "0")
    await ring.hover()
    /** Moving focus opens this tooltip while the previous one still fades out. */
    const preview = chat.locator('[role="tooltip"][data-open]')
    await expect(preview).toContainText("Shorten the draft")
    expect(server.chats).toHaveLength(0)
    await input.fill("Normal draft")
    await expect(ring).toHaveAccessibleName(/Context.*%/)
    await expect(arc).toHaveAttribute("stroke-dashoffset", /^[1-9]\d?$/)
    await chat.mouse.move(2, 2)
    await expect(preview).toHaveCount(0)
    await chat
      .getByRole("button", { name: /^More(: \d| options:)/ })
      .press("Tab")
    await expect(ring).toBeFocused()
    await expect(preview).toContainText(/About .* of .* tokens/)
    await expect(preview).toContainText("Draft and selections")
    await expect(preview).toContainText("Reserved for reply")
    const dialog = chat.getByRole("dialog")
    await input.press("Enter")
    await expect(chat.getByText("Fixture response.")).toBeVisible()
    expect(lastPromptText(server.chats)).toContain("Normal draft")
    await chat.getByRole("button", { name: /Context.*%/ }).click()
    await dialog.getByRole("button", { name: "Compact conversation" }).click()
    const summary = dialog.getByRole("textbox")
    await expect(summary).toHaveValue(/Normal draft/)
    await summary.fill("Edited goal")
    await dialog.getByRole("button", { name: "Start a new draft" }).click()
    await expect(input).toHaveValue(/Edited goal/)
    expect(server.chats).toHaveLength(1)
  } finally {
    await server.close()
  }
})

test("@critical manage an indexed document across reloads", async ({
  extension
}) => {
  const page = await extension.context.newPage()
  await page.goto(
    `chrome-extension://${extension.extensionId}/options.html?tab=knowledge`
  )
  const library = page.locator('[data-settings-focus-id="document-library"]')
  await expect(library.getByText(/Add a file to search/)).toBeVisible()
  await library.locator("input[type=file]").setInputFiles({
    name: "Library.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Observations about the blue kingfisher by the river.")
  })
  await expect(library.getByText("Library.txt", { exact: true })).toBeVisible()
  await expect(library.getByRole("button", { name: "Preview" })).toBeVisible({
    timeout: 15000
  })
  await page.reload()
  const search = library.getByRole("searchbox")
  await search.fill("absent")
  await expect(library.getByText("No matching documents")).toBeVisible()
  await search.fill("kingfisher")
  await expect(library.getByText(/blue kingfisher/)).toBeVisible()
  await library.getByRole("button", { name: "Reindex" }).click()
  await expect(library.getByRole("button", { name: "Remove" })).toBeEnabled()
  await expect(library.getByRole("alert")).toHaveCount(0)
  await library.getByRole("button", { name: "Remove" }).click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove" })
    .click()
  await expect(search).toHaveCount(0)
  await expect(library.getByText(/Add a file to search/)).toBeVisible()
})

test("@critical compare selected tabs and open the source passage", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    pages: {
      "/a": "<title>Harbour notes</title><article>The coastal route passes the old harbour on its way to the lighthouse.</article>",
      "/b": "<title>Forest notes</title><article>The inland route passes a forest and a campsite on its way to the lighthouse.</article>"
    }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const pages: (typeof panel)[] = []
    for (const path of ["/a", "/b"]) {
      const article = await extension.context.newPage()
      await article.goto(server.origin + path)
      pages.push(article)
    }
    await panel.bringToFront()
    const input = panel.locator("#chat-input-textarea")
    await input.fill("Which is shorter?")
    await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
    for (const name of ["Harbour notes", "Forest notes"])
      await panel.getByRole("button", { name, exact: true }).click()
    await panel.getByRole("button", { name: "Compare tabs" }).click()
    await expect(input).toHaveValue(
      /Compare the selected tabs.*\s+Which is shorter/
    )
    await panel.getByRole("button", { name: /Context.*%/ }).click()
    const context = panel.getByRole("dialog")
    await expect(context.getByRole("button", { name: "Detach" })).toHaveCount(2)
    await context.getByText("Harbour notes", { exact: true }).click()
    await expect(context.getByText(/old harbour/)).toBeVisible()
    await panel.keyboard.press("Escape")
    await input.press("Enter")
    await expect(panel.getByText("Noted.")).toBeVisible({ timeout: 15000 })
    expect(lastPromptText(server.chats)).toContain("old harbour")
    expect(lastPromptText(server.chats)).toContain("campsite")
    await panel.getByRole("button", { name: /View \d+ sources/ }).click()
    await panel
      .getByRole("dialog")
      .getByRole("button", {
        name: /Harbour notes|Forest notes|Selected tab context/i
      })
      .first()
      .click()
    await panel.getByRole("button", { name: "Show passage" }).click()
    await expect
      .poll(async () =>
        (
          await Promise.all(
            pages.map((page) =>
              page.evaluate(() => window.getSelection()?.toString())
            )
          )
        ).join("")
      )
      .toMatch(/route passes/)
  } finally {
    await server.close()
  }
})

test("@critical a local-only site is never offered as chat context", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    pages: {
      "/restricted":
        "<title>Restricted article</title><article>Private notebook passage.</article>"
    }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    await panel.evaluate(
      async (pattern) =>
        chrome.storage.sync.set({
          "browser-per-site-profiles": JSON.stringify({
            profiles: [
              {
                id: "rule",
                name: pattern,
                pattern,
                enabled: true,
                tabContext: "inherit",
                groundedOnly: "inherit",
                localOnly: true
              }
            ]
          })
        }),
      new URL(server.origin).hostname
    )
    await panel.reload()
    const article = await extension.context.newPage()
    await article.goto(server.origin + "/restricted")
    await panel.bringToFront()
    await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
    await expect(panel.getByRole("dialog")).toBeVisible()
    await expect(
      panel.getByRole("button", { name: "Restricted article", exact: true })
    ).toHaveCount(0)
  } finally {
    await server.close()
  }
})

test("@critical hide metadata-only chat attachments until a document has saved text", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({ model })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    await panel.evaluate(() =>
      chrome.storage.sync.set({
        "file-upload-config": JSON.stringify({
          maxFileSize: 20971520,
          autoEmbedFiles: false,
          showEmbeddingProgress: true,
          embeddingBatchSize: 3
        })
      })
    )
    await panel.reload()
    const file = {
      name: "Observations.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("The little grebe was nesting on a floating island.")
    }
    const picker = panel.waitForEvent("filechooser")
    await panel.getByRole("button", { name: "Ask about a file" }).click()
    await (
      await picker
    ).setFiles([
      file,
      {
        name: "options.html",
        mimeType: "text/html",
        buffer: Buffer.from(
          "<html><body><p>Settings for the extension.</p></body></html>"
        )
      }
    ])
    await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
    await expect(
      panel.getByRole("button", { name: "2 attachments" })
    ).toBeVisible()
    const options = await extension.context.newPage()
    await options.goto(
      `chrome-extension://${extension.extensionId}/options.html?tab=knowledge`
    )
    const library = options.locator(
      '[data-settings-focus-id="document-library"]'
    )
    await expect(library.getByText(/Add a file to search/)).toBeVisible()
    await expect(library.getByRole("listitem")).toHaveCount(0)
    await expect(library.getByRole("searchbox")).toHaveCount(0)
    const pending = options.waitForEvent("filechooser")
    await library.getByRole("button", { name: "Add file" }).click()
    await (await pending).setFiles(file)
    await expect(library.getByRole("button", { name: "Preview" })).toBeEnabled({
      timeout: 15000
    })
    await library.getByRole("button", { name: "Preview" }).click()
    await expect(library.getByText(/floating island/)).toBeVisible()
    await expect(library.getByRole("listitem")).toHaveCount(1)
    expect(server.chats).toHaveLength(0)
  } finally {
    await server.close()
  }
})

test("@critical a page keeps its title, headings and table, and Show passage finds it", async ({
  extension
}) => {
  const model = "fixture-chat"
  const title = "acme/tide-4-tables · Acme Hub"
  const server = await startFakeChatServer({
    model,
    reply: "Noted.",
    pages: {
      "/tides": `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
        <meta property="og:site_name" content="Acme Hub"></head><body><main><article>
        <h1>Tide tables</h1><p>The harbour office measures both gates every morning.</p>
        <h2>Heights</h2><table><thead><tr><th>Gate</th><th>High</th><th>Low</th></tr></thead>
        <tbody><tr><td>North</td><td>4.2 m</td><td>0.6 m</td></tr><tr><td>South</td><td>3.9 m</td><td>0.8 m</td></tr></tbody></table>
        </article></main></body></html>`
    }
  })
  try {
    const page = await extension.context.newPage()
    await page.goto(`${server.origin}/tides`)
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model
    })
    await toggleTab(panel, title)
    await ask(panel, server, "How high is the north gate?")
    const prompt = lastPromptText(server.chats)
    expect(prompt).toContain("## Heights")
    expect(prompt).toContain("| Gate | High | Low |")
    expect(prompt).toContain("| North | 4.2 m | 0.6 m |")

    await panel.getByRole("button", { name: /View \d+ source/ }).click()
    await panel
      .getByRole("dialog")
      .getByRole("button", { name: title })
      .first()
      .click()
    await panel.getByRole("button", { name: "Show passage" }).click()
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toContain("harbour office measures")
  } finally {
    await server.close()
  }
})
