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
    await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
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
    expect(JSON.stringify(server.chats[0])).toContain(
      "language and script of the user's question"
    )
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
    expect(JSON.stringify(server.chats[1])).toContain(
      "Match the language the speaker uses"
    )
    const pending = panel.waitForEvent("download")
    await sheet.getByRole("button", { name: /Export notes/ }).click()
    const download = await pending
    expect(await readFile(await download.path(), "utf8")).toMatch(
      /Coastal geography[\s\S]*What opens\?[\s\S]*0:12[\s\S]*Summary and chapters/
    )
    await video.goto("about:blank")
    await panel.bringToFront()
    await sheet.getByRole("button", { name: "Summary and chapters" }).click()
    await expect(sheet.getByRole("alert")).toContainText(
      "no longer shows this video"
    )
    expect(server.chats).toHaveLength(2)
  } finally {
    await server.close()
  }
})

test("@critical Video notes reads an open YouTube transcript after in-page navigation", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({
    model,
    reply:
      "**Main points**\n\n* Compilation tez hai [1:33]\n* Unverified [9:45]"
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const video = await extension.context.newPage()
    const old = "https://www.youtube.com/watch?v=previous"
    await video.route("https://www.youtube.com/**", (route) =>
      route.request().url() === old
        ? route.fulfill({
            contentType: "text/html",
            body: `
        <title>Previous video</title>
        <script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"previous"}};</script>
        <ytd-watch-flexy video-id="previous">
          <ytd-transcript-renderer><div class="cue-group">Previous transcript</div></ytd-transcript-renderer>
        </ytd-watch-flexy>`
          })
        : route.fulfill({ status: 403, body: "" })
    )
    await video.goto(old)
    await video.evaluate(() => {
      history.pushState({}, "", "/watch?v=current")
      document.title = "Laptop review - YouTube"
      document.body.insertAdjacentHTML(
        "beforeend",
        `
        <ytd-watch-flexy video-id="current">
          <div id="description" style="white-space:pre-wrap">0:00 Intro\n1:04 Compiler benchmarks\n3:15 Conclusions</div>
          <ytd-engagement-panel-section-list-renderer target-id="engagement-panel-timeline-view-consolidated" visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED">
            <button aria-pressed="true">Transcript</button>
            <input placeholder="Search transcript"/>
            <transcript-segment-view-model>
              <div class="ytwTranscriptSegmentViewModelTimestamp">1:33</div>
              <span class="ytAttributedStringHost" role="text">आई हैव टू लैपटॉप्स। एंड दिस इज़ हाउ दोनों लैपटॉप काम करते हैं।</span>
            </transcript-segment-view-model>
          </ytd-engagement-panel-section-list-renderer>
        </ytd-watch-flexy>`
      )
    })
    await panel.bringToFront()
    await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
    const sheet = panel.getByRole("dialog")
    await sheet.getByRole("button", { name: "Video notes" }).click()
    await expect(sheet.getByText(/दोनों लैपटॉप/)).toBeVisible()
    await expect(
      sheet.getByRole("button", { name: "Seek to 1:33" })
    ).toBeVisible()
    await expect(sheet.getByText(/Previous transcript/)).toHaveCount(0)
    await sheet
      .locator("summary")
      .filter({ hasText: "YouTube chapters" })
      .click()
    await expect(sheet.getByText(/Compiler benchmarks/)).toBeVisible()
    expect(server.chats).toHaveLength(0)
    await sheet.getByRole("button", { name: "Summary and chapters" }).click()
    const note = sheet.getByRole("article")
    await expect(note.locator("strong")).toHaveText("Main points")
    await expect(note.locator("ul li")).toHaveCount(2)
    await expect(
      note.locator("ul").getByRole("button", { name: "Seek to 1:33" })
    ).toBeVisible()
    await expect(
      note.getByRole("button", { name: "Seek to 9:45" })
    ).toHaveCount(0)
    await expect(
      note.locator("ol").getByRole("button", { name: "Seek to 1:04" })
    ).toBeVisible()
    expect(JSON.stringify(server.chats)).toContain(
      "Copy its time and title exactly"
    )
    expect(JSON.stringify(server.chats)).toContain(
      "Write in conversational Roman Hinglish"
    )
    expect(JSON.stringify(server.chats)).not.toContain("by default, en")
    const pending = panel.waitForEvent("download")
    await sheet.getByRole("button", { name: /Export notes/ }).click()
    const download = await pending
    expect(download.suggestedFilename()).toBe("Laptop review - notes.md")
    const md = await readFile(await download.path(), "utf8")
    expect(md).toContain("**Main points**")
    expect(md).toContain(
      "[1:04](https://www.youtube.com/watch?v=current&t=64s) Compiler benchmarks"
    )
    expect(md).toContain(
      "[1:33](https://www.youtube.com/watch?v=current&t=93s)"
    )
  } finally {
    await server.close()
  }
})

test("@critical Video notes saves the summary prompt in IndexedDB and restores the default", async ({
  extension
}) => {
  const model = "fixture-chat"
  const server = await startFakeChatServer({ model })
  try {
    const panel = await extension.context.newPage()
    await panel.setViewportSize({ width: 350, height: 640 })
    await openConfiguredPanel(panel, extension.extensionId, {
      model,
      origin: server.origin
    })
    const video = await extension.context.newPage()
    const url = "https://www.coursera.org/learn/test/lecture/123"
    await video.route(url, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<meta charset="utf-8"><title>Course</title><video></video><span class="rc-Phrase" data-start="0">आज की बात</span>'
      })
    )
    await video.goto(url)
    const openNotes = async () => {
      await panel.bringToFront()
      await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
      await panel
        .getByRole("button", { name: "Video notes", exact: true })
        .click()
      await expect(panel.getByText(/आज की बात/)).toBeVisible()
    }
    const edit = panel.getByRole("button", { name: "Edit summary prompt" })
    const dialog = panel.getByRole("dialog", { name: "Edit summary prompt" })
    const field = dialog.getByRole("textbox")
    const save = dialog.getByRole("button", { name: "Save", exact: true })
    const custom = "Write exactly three bullets in Roman Hinglish."
    await openNotes()
    await edit.click()
    await expect(field).toHaveValue(/Match the language/)
    const initial = await field.inputValue()
    await field.fill("   ")
    await expect(save).toBeDisabled()
    await field.fill(custom)
    await save.click()
    await expect(dialog).toBeHidden()
    expect(server.chats).toHaveLength(0)
    expect(
      await panel.evaluate(async () =>
        JSON.stringify([
          localStorage,
          await chrome.storage.local.get(null),
          await chrome.storage.sync.get(null)
        ])
      )
    ).not.toContain(custom)
    expect(
      await panel.evaluate(async () =>
        (await indexedDB.databases()).map((db) => db.name)
      )
    ).toContain("VideoNotesPreferences")
    await panel.reload()
    await openNotes()
    await edit.click()
    await expect(field).toHaveValue(custom)
    await field.fill("Discard this")
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await panel.getByRole("button", { name: "Summary and chapters" }).click()
    await expect(panel.getByRole("article")).toContainText("Noted.")
    expect(lastPromptText(server.chats)).toContain(custom)
    expect(lastPromptText(server.chats)).not.toMatch(
      /Discard this|use Devanagari for Hindi/
    )
    await panel.getByLabel("Ask about this range").fill("What happened?")
    await panel.getByRole("button", { name: "Send", exact: true }).click()
    await expect(panel.getByRole("article").first()).toContainText(
      "What happened?"
    )
    await expect.poll(() => server.chats.length).toBe(2)
    expect(lastPromptText(server.chats)).not.toContain(custom)
    await edit.click()
    await dialog.getByRole("button", { name: "Reset to default" }).click()
    await expect(field).toHaveValue(initial)
    await save.click()
    await panel.getByRole("button", { name: "Summary and chapters" }).click()
    await expect.poll(() => server.chats.length).toBe(3)
    expect(lastPromptText(server.chats)).toContain(initial)
    expect(lastPromptText(server.chats)).toContain("use Devanagari for Hindi")
    expect(lastPromptText(server.chats)).not.toContain(custom)
  } finally {
    await server.close()
  }
})
