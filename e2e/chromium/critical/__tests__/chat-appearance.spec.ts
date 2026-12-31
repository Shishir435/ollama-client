import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"
import { selectionToolbar } from "../../fixtures/selection-toolbar"

test("@critical appearance previews and updates an open chat, persists and resets", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    reply: "Use the local date format.\n\n```js\nconst date = new Date()\n```"
  })
  try {
    const chat = await extension.context.newPage()
    await chat.setViewportSize({ width: 350, height: 680 })
    await openConfiguredPanel(chat, extension.extensionId, {
      origin: server.origin,
      model
    })
    const input = chat.locator("#chat-input-textarea")
    await input.fill("How do I format a date?")
    await input.press("Enter")
    const code = chat.locator("pre.hljs")
    await expect(code.locator(".hljs-keyword").first()).toBeVisible()
    const options = await extension.context.newPage()
    await options.setViewportSize({ width: 1280, height: 1000 })
    await options.goto(
      `chrome-extension://${extension.extensionId}/options.html?tab=appearance`
    )
    const radio = (name: string) =>
      options.getByRole("radio", { name, exact: true })
    await expect(radio("Zinc")).toBeChecked()
    const user = chat.locator('[data-message-body="user"]')
    await expect(user).toHaveCSS("font-size", "15px")
    for (const choice of [
      "Dark",
      "Ocean",
      "Teal",
      "Compact",
      "Rounded",
      "Midnight"
    ]) {
      await radio(choice).check()
    }
    await options
      .getByRole("button", { name: "Increase chat font size" })
      .click()
    await expect(user).toHaveCSS("font-size", "16px")
    await expect(user).toHaveCSS("border-radius", "14px")
    await expect(chat.locator("html")).toHaveClass(/dark/)
    await expect(chat.locator("html")).toHaveAttribute("data-palette", "ocean")
    await expect(chat.locator("html")).toHaveAttribute("data-accent", "teal")
    await expect(chat.locator("[data-message-spacing]").first()).toHaveCSS(
      "padding-top",
      "6px"
    )
    await expect(code).toHaveCSS("background-color", "rgb(23, 28, 48)")
    await expect(code.locator("code")).toHaveCSS("color", "rgb(225, 230, 255)")
    await expect(code.locator(".hljs-keyword").first()).toHaveCSS(
      "color",
      "rgb(198, 171, 255)"
    )
    await radio("Minimal").check()
    await expect(user).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await options.reload()
    await expect(radio("Minimal")).toBeChecked()
    await expect(radio("Ocean")).toBeChecked()
    await expect(options.locator('[data-message-body="user"]')).toHaveCSS(
      "font-size",
      "16px"
    )
    await options.goto(
      `chrome-extension://${extension.extensionId}/options.html?tab=general&focus=color-theme`
    )
    await expect(radio("Ocean")).toBeFocused()
    await options.keyboard.press("ArrowRight")
    await expect(radio("Forest")).toBeChecked()
    await expect(chat.locator("html")).toHaveAttribute("data-palette", "forest")
    await radio("Paper").check()
    await expect(code).toHaveCSS("background-color", "rgb(250, 245, 233)")
    await expect(code.locator("code")).toHaveCSS("color", "rgb(66, 55, 44)")
    await options.goto(
      `chrome-extension://${extension.extensionId}/options.html?tab=all`
    )
    await options.getByRole("button", { name: /Changed by you/ }).click()
    await options
      .getByRole("button", { name: "Reset Color theme", exact: true })
      .click()
    await expect(chat.locator("html")).toHaveAttribute("data-palette", "zinc")
    await expect(chat.locator("html")).toHaveAttribute("data-accent", "teal")
    await options
      .getByRole("button", { name: "Message layout", exact: true })
      .click()
    await expect(radio("Minimal")).toBeFocused()
    await options.setViewportSize({ width: 320, height: 650 })

    expect(
      await options
        .locator("main")
        .evaluate((el) => el.scrollWidth <= el.clientWidth)
    ).toBe(true)
    await options.getByRole("button", { name: "Reset appearance" }).click()
    await options
      .getByRole("alertdialog")
      .getByRole("button", { name: "Reset", exact: true })
      .click()
    await expect(radio("System")).toBeChecked()
    await expect(radio("Zinc")).toBeChecked()
    await expect(user).toHaveCSS("font-size", "15px")
    await expect(user).toHaveCSS("border-radius", "8px")
    await expect(chat.locator("html")).toHaveAttribute(
      "data-syntax",
      "adaptive"
    )
  } finally {
    await server.close()
  }
})

test("@critical selection appearance stays inside the shadow root", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    pages: {
      "/sample":
        "<!doctype html><style>html{font-size:10px;--primary:red}</style><p>Select a passage on this page.</p>"
    }
  })
  try {
    const options = await extension.context.newPage()
    await openConfiguredPanel(options, extension.extensionId, {
      model,
      origin: server.origin
    })
    await options.evaluate(async () => {
      await chrome.storage.sync.set({
        "content-extraction-config": JSON.stringify({
          selectionActionsEnabled: true,
          selectionActionsMinChars: 3
        })
      })
    })
    await options.goto(
      `chrome-extension://${extension.extensionId}/options.html?tab=appearance`
    )
    await options.getByRole("radio", { name: "Light", exact: true }).check()
    await options.getByRole("radio", { name: "Violet", exact: true }).check()
    const site = await extension.context.newPage()
    await site.goto(server.origin + "/sample")
    await site.locator("p").click({ clickCount: 3 })
    const overlay = selectionToolbar(options, site)
    const look = async () => (await overlay.all("#selection-actions-root"))[0]
    await expect.poll(() => overlay.all(".sa-toolbar")).toHaveLength(1)
    /** The page can neither press the toolbar nor read what is in it. */
    expect(
      await site.evaluate(
        () => document.querySelector("provider-selection-actions")?.shadowRoot
      )
    ).toBeNull()
    /** The strip clips, so a focus ring needs 3px between a control and its edge. */
    const [{ box: edge }] = await overlay.all(".sa-toolbar-strip")
    const controls = await overlay.all(
      ".sa-toolbar-strip button, .sa-toolbar-strip select"
    )
    const ringRoom = Math.min(
      ...controls.flatMap(({ box }) => [
        box.top - edge.top,
        edge.bottom - box.bottom,
        box.left - edge.left,
        edge.right - box.right
      ])
    )
    expect(ringRoom).toBeGreaterThanOrEqual(3)
    await expect.poll(look).toMatchObject({
      palette: "violet",
      primary: "#6742ab",
      chatFontSize: "15px"
    })
    await options.getByRole("radio", { name: "Rose", exact: true }).check()
    await expect.poll(look).toMatchObject({ primary: "#b32253" })
    await options
      .getByRole("button", { name: "Increase chat font size" })
      .click()
    await expect.poll(look).toMatchObject({ chatFontSize: "16px" })
    await site.bringToFront()
    await overlay.click(".sa-toolbar button", "Summarize")
    await expect
      .poll(() => overlay.all(".sa-result .sa-markdown"))
      .toMatchObject([{ fontSize: "16px" }])
    await expect(site.locator(":root")).toHaveCSS("--primary", "red")
    await expect(site.locator(":root")).not.toHaveAttribute("data-palette")
  } finally {
    await server.close()
  }
})
