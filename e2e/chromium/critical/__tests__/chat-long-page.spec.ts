import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

const MODEL = "long-page:1b"

/** An hour of captions, one every four seconds. */
const captions = Array.from({ length: 900 }, (_, i) => {
  const time = `${Math.floor(i / 15)}:${String((i % 15) * 4).padStart(2, "0")}`
  return `<p>${time} caption ${i} with a few words spoken here</p>`
}).join("")

test("@critical an hour of video is summed up to its end, and a time plays it", async ({
  extension
}) => {
  let part = 0
  const server = await startFakeChatServer({
    model: MODEL,
    pages: {
      "/talk": `<!doctype html><title>Talk</title><main><h1>Talk</h1><video></video>${captions}</main>`
    },
    reply: (chat) => {
      const prompt = chat.messages?.at(-1)?.content ?? ""
      const time = /^\[(\d+:\d{2})\]/m.exec(prompt)?.[1]
      return time && !prompt.startsWith("Notes")
        ? `### Part ${++part}\n- [${time}] Something said at ${time}.\n`
        : "The whole talk in short."
    }
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const talk = await extension.context.newPage()
    await talk.goto(`${server.origin}/talk`)

    const composer = panel.locator("#chat-input-textarea")
    await composer.fill("summarize this video")
    await composer.press("Enter")

    const answer = panel.locator("[data-message-body=assistant]").last()
    await expect(answer).toContainText("The whole talk in short.", {
      timeout: 30_000
    })
    expect(part).toBeGreaterThan(3)
    await expect(answer.getByRole("heading")).toHaveCount(part)
    /** The overview is written last and shown first. */
    expect(await answer.innerText()).toMatch(
      /The whole talk in short\.[\s\S]*Part 1/
    )
    const prompts = server.chats.map((chat) => chat.messages?.at(-1)?.content)
    expect(prompts.join("\n")).toContain("caption 899 ")

    const last = answer.getByRole("button", { name: /\d:\d{2}/ }).last()
    const [minutes, seconds] = (await last.innerText()).split(":").map(Number)
    expect(minutes).toBeGreaterThan(30)
    await last.dispatchEvent("click")
    await expect
      .poll(() =>
        talk.evaluate(() => document.querySelector("video")?.currentTime)
      )
      .toBe(minutes * 60 + seconds)
  } finally {
    await server.close()
  }
})
