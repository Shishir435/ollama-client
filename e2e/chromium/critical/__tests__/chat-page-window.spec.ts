import { expect, test } from "../../fixtures/extension"
import {
  type ChatBody,
  lastPromptText,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/**
 * A question about the open page is answered whatever the page's length and
 * language, in the windows small models have. A mid-length page used to fill
 * the window through the page tool, and a shorter one did in Chinese or Hindi,
 * where a character costs more; the turn then ended with an error.
 */

const MODEL = "fixture-chat"

const FILLER = {
  en: "The harbour crew mended the boat before the storm came in and then ate together while they planned the next day. ",
  hi: "बंदरगाह के कर्मचारियों ने तूफान आने से पहले नाव की मरम्मत की और फिर सभी ने मिलकर भोजन किया। ",
  zh: "港口的工作人员在暴风雨来临之前修好了这艘船，然后大家一起吃了晚饭，讨论第二天的计划。"
}
type Language = keyof typeof FILLER

const FACT: Record<Language, string> = {
  en: "The boat is called Marigold.",
  hi: "नाव का नाम गेंदा है।",
  zh: "这艘船的名字叫金盏花。"
}
const QUESTION: Record<Language, string> = {
  en: "What is the boat called?",
  hi: "नाव का नाम क्या है?",
  zh: "这艘船叫什么名字？"
}
const LENGTHS = { short: 1_000, middle: 9_500, long: 60_000 }

const page = (language: Language, characters: number): string => {
  const paragraph = FILLER[language].repeat(4)
  const count = Math.ceil(characters / paragraph.length)
  const body = Array.from(
    { length: count },
    (_, index) => `<p>${index + 1}. ${paragraph}</p>`
  ).join("")
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>Boat ${language} ${characters}</title></head><body><main><article><h1>Boat</h1><p>${FACT[language]}</p>${body}</article></main></body></html>`
}

const caseOf = (language: Language, length: keyof typeof LENGTHS) => ({
  language,
  path: `/${language}-${length}`,
  html: page(language, LENGTHS[length])
})
const CASES = {
  8_192: [
    caseOf("en", "short"),
    caseOf("en", "middle"),
    caseOf("en", "long"),
    caseOf("hi", "middle"),
    caseOf("zh", "middle")
  ],
  16_384: [caseOf("zh", "middle")]
}

for (const [contextLength, cases] of Object.entries(CASES))
  for (const tools of [true, false])
    test(`@critical pages of any length fit a ${contextLength} window ${tools ? "with" : "without"} tools`, async ({
      extension
    }) => {
      test.setTimeout(120_000)
      const readPage = (chat: ChatBody) =>
        tools && chat.tools?.length && chat.messages?.at(-1)?.role !== "tool"
      const server = await startFakeChatServer({
        model: MODEL,
        contextLength: Number(contextLength),
        capabilities: tools ? ["completion", "tools"] : ["completion"],
        pages: Object.fromEntries(cases.map(({ path, html }) => [path, html])),
        reply: "It is Marigold.",
        onChat: (chat, response) => {
          if (!readPage(chat)) return false
          const call = { function: { name: "current_tab", arguments: {} } }
          response.end(
            `${JSON.stringify({
              model: MODEL,
              message: { role: "assistant", content: "", tool_calls: [call] },
              done: true
            })}\n`
          )
          return true
        }
      })
      try {
        const panel = await extension.context.newPage()
        await openConfiguredPanel(panel, extension.extensionId, {
          origin: server.origin,
          model: MODEL
        })
        const tab = await extension.context.newPage()
        const composer = panel.locator("#chat-input-textarea")
        const answers = panel.locator("[data-message-body=assistant]")
        for (const { path, language } of cases)
          await test.step(path, async () => {
            const sent = server.chats.length
            await tab.goto(server.origin + path)
            await tab.bringToFront()
            await composer.fill(QUESTION[language])
            const send = panel.getByRole("button", { name: "Send message" })
            await expect(send).toBeEnabled()
            await send.dispatchEvent("click")
            await expect(answers.last()).toContainText("It is Marigold.", {
              timeout: 20_000
            })
            expect(server.chats.length - sent).toBe(tools ? 2 : 1)
            expect(lastPromptText(server.chats)).toContain(FACT[language])
            await panel
              .getByRole("button", { name: "New chat", exact: true })
              .first()
              .dispatchEvent("click")
            await expect(answers).toHaveCount(0)
          })
      } finally {
        await server.close()
      }
    })
