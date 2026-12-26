import { expect, test } from "../../chromium/fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../chromium/fixtures/fake-chat-server"

const MODEL = "fixture-chat"

test("Edge opens the side panel, keeps chat history and strips Origin", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL, reply: "Noted." })
  try {
    const page = await extension.context.newPage()
    await openConfiguredPanel(page, extension.extensionId, {
      model: MODEL,
      origin: server.origin
    })
    expect(await page.evaluate(() => navigator.userAgent)).toContain("Edg/")

    const contexts = () =>
      page.evaluate(async () =>
        (await chrome.runtime.getContexts({})).map(
          (context) => `${context.contextType} ${context.documentUrl ?? ""}`
        )
      )

    const composer = page.locator("#chat-input-textarea")
    await composer.fill("Remember the harbour.")
    await composer.press("Enter")
    await expect(page.getByText("Noted.")).toBeVisible()

    /** Ollama answers 403 to an Origin it does not know, so none may be sent. */
    expect(server.chatOrigins).toEqual([undefined])

    expect(await contexts()).toContainEqual(
      expect.stringMatching(/^OFFSCREEN_DOCUMENT .*\/persistence-host\.html/)
    )

    /** `sidePanel.open` needs a real user gesture, hence a clicked button. */
    await page.evaluate(async () => {
      const windowId = (await chrome.windows.getCurrent()).id as number
      const button = document.createElement("button")
      button.id = "open-side-panel"
      button.style.cssText =
        "position:fixed;inset:0 auto auto 0;z-index:99999;width:40px;height:40px"
      button.onclick = () => void chrome.sidePanel.open({ windowId })
      document.body.append(button)
    })
    await page.locator("#open-side-panel").click()
    await expect
      .poll(contexts)
      .toContainEqual(expect.stringMatching(/^SIDE_PANEL .*\/sidepanel\.html/))

    await extension.restart()
    const reopened = await extension.context.newPage()
    await reopened.goto(
      `chrome-extension://${extension.extensionId}/sidepanel.html`
    )
    /** The chat title repeats this text, so look only among the messages. */
    await expect(
      reopened
        .getByTestId("virtuoso-item-list")
        .getByText("Remember the harbour.")
    ).toBeVisible()
  } finally {
    await server.close()
  }
})
