import { readFile } from "node:fs/promises"
import { expect, test } from "../../fixtures/extension"
import {
  lastPromptText,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

test("@critical video notes search, range, citations, export and navigation", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    reply: "The harbour opens [0:12]. Unverified [9:30]."
  })
  try {
    const panel = await extension.context.newPage()
    await panel.setViewportSize({ width: 350, height: 680 })
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const video = await extension.context.newPage()
    const url = "https://www.coursera.org/learn/test/lecture/123"
    await video.route(url, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<title>Coastal geography</title><video></video>
      <span class="rc-Phrase" data-start="0">Preamble</span>
      <span class="rc-Phrase" data-start="12">The harbour opens.</span>
      <span class="rc-Phrase" data-start="25">Appendix</span>
      <p>Unrelated material</p>`
      })
    )
    await video.goto(url)
    await panel.bringToFront()
    await panel.getByRole("button", { name: /^More: / }).click()
    const sheet = panel.getByRole("dialog")
    await sheet.getByRole("button", { name: "Video notes" }).click()
    await expect(sheet.getByText("Preamble", { exact: false })).toBeVisible()
    const search = sheet.getByRole("searchbox")
    await search.fill("HARBOUR")
    await expect(sheet.getByText(/The harbour opens/)).toBeVisible()
    await expect(sheet.getByText(/Preamble/)).toHaveCount(0)
    await search.clear()
    await sheet.getByLabel("From", { exact: true }).fill("0:12")
    await sheet.getByLabel("Until", { exact: true }).fill("0:25")
    expect(server.chats).toHaveLength(0)
    await sheet.getByLabel("Ask about this range").fill("What opens?")
    await sheet.getByRole("button", { name: "Send", exact: true }).click()
    await expect(sheet.getByRole("article")).toContainText("Unverified")
    expect(lastPromptText(server.chats)).toContain("The harbour opens")
    expect(lastPromptText(server.chats)).not.toMatch(
      /Preamble|Appendix|Unrelated/
    )
    await expect(
      sheet.getByRole("button", { name: "Seek to 9:30" })
    ).toHaveCount(0)
    await sheet
      .getByRole("article")
      .locator("p")
      .getByRole("button", { name: "Seek to 0:12" })
      .click()
    await expect
      .poll(() =>
        video
          .locator("video")
          .evaluate((v) => (v as HTMLVideoElement).currentTime)
      )
      .toBe(12)
    await panel.bringToFront()
    await sheet.getByRole("button", { name: "Summary and chapters" }).click()
    await expect(sheet.getByRole("article")).toHaveCount(2)
    await expect(sheet.getByRole("article").first()).toContainText("Unverified")
    const pending = panel.waitForEvent("download")
    await sheet.getByRole("button", { name: /Export notes/ }).click()
    const download = await pending
    expect(await readFile(await download.path(), "utf8")).toMatch(
      /Coastal geography[\s\S]*What opens\?[\s\S]*0:12[\s\S]*Summary and chapters/
    )
    await video.goto("about:blank")
    await panel.bringToFront()
    await sheet.getByRole("button", { name: "Summary and chapters" }).click()
    await expect(sheet.getByRole("alert")).toContainText("read this page")
    expect(server.chats).toHaveLength(2)
  } finally {
    await server.close()
  }
})
