import { expect, test } from "../../fixtures/extension"
import {
  lastPromptText,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

test("@critical workspace chats, model, instructions and documents survive switching and reload", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({ model })
  try {
    const panel = await extension.context.newPage()
    await panel.setViewportSize({ width: 350, height: 680 })
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const input = panel.locator("#chat-input-textarea")
    const button = (name: string) =>
      panel.getByRole("button", { name, exact: true })
    const drawer = button("Chat Sessions")
    const picker = panel.getByRole("combobox", {
      name: "Workspace",
      exact: true
    })
    await input.fill("Default notes")
    await input.press("Enter")
    await expect(panel.getByText("Noted.", { exact: true })).toBeVisible()
    await drawer.click()
    await button("New workspace").click()
    await panel.getByLabel("Workspace name").fill("Development")
    await panel
      .getByLabel("Instructions", { exact: true })
      .fill("Use concise code samples.")
    await panel
      .getByLabel("Preferred model")
      .selectOption({ label: "fixture-chat · ollama" })
    await button("Save").click()
    await expect(picker).toHaveValue(/.+/)
    await expect(
      panel.getByRole("dialog").getByText("Default notes")
    ).toHaveCount(0)
    await button("Documents").click()
    await expect(panel.getByText(/New files go to Development/)).toBeVisible()
    await panel.keyboard.press("Escape")
    await expect(button("Documents")).toBeVisible()
    await panel.keyboard.press("Escape")
    await input.fill("Explain a closure")
    await input.press("Enter")
    await expect(panel.getByText("Noted.", { exact: true })).toBeVisible()
    expect(lastPromptText(server.chats)).toContain("Use concise code samples.")
    expect(lastPromptText(server.chats)).not.toContain("Default notes")
    await panel.reload()
    await expect(
      panel.getByText("Explain a closure", { exact: true }).first()
    ).toBeVisible()
    await drawer.click()
    await picker.selectOption({ label: "Default workspace" })
    await panel.keyboard.press("Escape")
    await expect(
      panel.getByText("Default notes", { exact: true }).first()
    ).toBeVisible()
    await input.fill("A second request")
    await input.press("Enter")
    await expect(panel.getByText("Noted.", { exact: true })).toHaveCount(2)
    expect(lastPromptText(server.chats)).not.toContain(
      "Use concise code samples."
    )
    await drawer.click()
    await button("Move chat").click()
    await button("Development").click()
    await expect(picker).toHaveValue(/.+/)
    await button("Edit workspace").click()
    await button("Delete workspace").click()
    await panel
      .getByRole("alertdialog")
      .getByRole("button", { name: "Remove" })
      .click()
    await expect(picker).toHaveValue("")
    await expect(
      panel.getByRole("dialog").getByText("Explain a closure", { exact: true })
    ).toBeVisible()
  } finally {
    await server.close()
  }
})

test("@critical local workspace refuses hosted inference before storing the draft", async ({
  extension
}) => {
  const model = "fixture:cloud"
  const server = await startFakeChatServer({ model })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    await panel.getByRole("button", { name: "Chat Sessions" }).click()
    await panel.getByRole("button", { name: "New workspace" }).click()
    await panel.getByLabel("Workspace name").fill("Personal")
    await panel.getByRole("switch", { name: "Local inference only" }).click()
    await panel.getByRole("button", { name: "Save", exact: true }).click()
    await expect(
      panel.getByRole("combobox", { name: "Workspace", exact: true })
    ).toHaveValue(/.+/)
    await panel.keyboard.press("Escape")
    const input = panel.locator("#chat-input-textarea")
    await input.fill("Private note")
    await input.press("Enter")
    await expect(
      panel.getByText("Choose a local model for this workspace.").first()
    ).toBeVisible()
    await expect(input).toHaveValue("Private note")
    expect(server.chats).toHaveLength(0)
  } finally {
    await server.close()
  }
})

test("@critical workspace keeps bookmarks local and parks attachments with their original draft", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    pages: { "/notes": "<title>Bird notes</title><p>Private page content</p>" }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const button = (name: string) =>
      panel.getByRole("button", { name, exact: true })
    const choose = panel.waitForEvent("filechooser")
    await button("Ask about a file").click()
    await (
      await choose
    ).setFiles({
      name: "Draft.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Content from the original draft.")
    })
    await expect(
      panel.getByText("Draft.txt", { exact: true }).first()
    ).toBeVisible()
    await button("Chat Sessions").click()
    await button("New workspace").click()
    await panel.getByLabel("Workspace name").fill("Research")
    await button("Save").click()
    await button("Saved pages").click()
    const save = button("Save current page")
    await expect(save).toBeVisible()
    const article = await extension.context.newPage()
    await article.goto(server.origin + "/notes")
    await article.bringToFront()
    await save.dispatchEvent("click")
    await panel.bringToFront()
    const link = panel.getByRole("link", { name: /Bird notes/ })
    await expect(link).toHaveAttribute("href", server.origin + "/notes")
    await panel.keyboard.press("Escape")
    await expect(button("Saved pages")).toBeVisible()
    await panel.keyboard.press("Escape")
    await expect(panel.getByText("Draft.txt", { exact: true })).toHaveCount(0)
    await button("Chat Sessions").click()
    const picker = panel.getByRole("combobox", {
      name: "Workspace",
      exact: true
    })
    await picker.selectOption({ label: "Default workspace" })
    await expect(picker).toHaveValue("")
    await panel.keyboard.press("Escape")
    await expect(
      panel.getByText("Draft.txt", { exact: true }).first()
    ).toBeVisible()
    await button("Chat Sessions").click()
    await picker.selectOption({ label: "Research" })
    await expect(picker).toHaveValue(/.+/)
    await panel.reload()
    await button("Chat Sessions").click()
    await button("Saved pages").click()
    await expect(link).toBeVisible()
    await button("Remove Bird notes").click()
    await expect(link).toHaveCount(0)
    expect(server.chats).toHaveLength(0)
  } finally {
    await server.close()
  }
})

test("@critical local inference keeps the workspace prompt and offers no model tools", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    capabilities: ["completion", "tools"]
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const button = (name: string) =>
      panel.getByRole("button", { name, exact: true })
    await button("Chat Sessions").click()
    await button("New workspace").click()
    await panel.getByLabel("Workspace name").fill("Local")
    await panel
      .getByLabel("Instructions", { exact: true })
      .fill("Use metric units.")
    await panel.getByRole("switch", { name: "Local inference only" }).click()
    await button("Save").click()
    await expect(
      panel.getByRole("combobox", { name: "Workspace", exact: true })
    ).toHaveValue(/.+/)
    await expect(button("Documents")).toHaveCount(0)
    await panel.keyboard.press("Escape")
    const input = panel.locator("#chat-input-textarea")
    await input.fill("How tall is a giraffe?")
    await input.press("Enter")
    await expect(panel.getByText("Noted.", { exact: true })).toBeVisible()
    expect(lastPromptText(server.chats)).toContain("Use metric units.")
    expect(server.chats.at(-1)?.tools ?? []).toHaveLength(0)
  } finally {
    await server.close()
  }
})
