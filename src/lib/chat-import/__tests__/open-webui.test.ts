import { describe, expect, it } from "vitest"
import openWebUi from "../../../../e2e/chromium/fixtures/chat-exports/open-webui.json"
import { buildChat } from "../build-chat"
import { isOpenWebUiChat, readOpenWebUiChat } from "../open-webui"
import { MAX_CHAT_NODES } from "../types"

const text = {
  untitled: "Untitled",
  placeholder: (kind: string, name?: string) =>
    `[no ${kind}${name ? `: ${name}` : ""}]`
}
const read = (value: unknown) => {
  const exported = readOpenWebUiChat(value)
  if (typeof exported === "string") return exported
  return { ...buildChat(exported, text), sourceId: exported.sourceId }
}
const chatOf = (value: unknown) => {
  const result = read(value)
  if (typeof result === "string" || !result.chat)
    throw new Error(`not read: ${JSON.stringify(result)}`)
  return { ...result.chat, placeholders: result.placeholders }
}
const history = (
  messages: Record<string, unknown>,
  currentId: string | null = null
) => ({ id: "c", title: "T", chat: { history: { messages, currentId } } })

describe("Open WebUI export", () => {
  it("keeps title, dates, both branches, model, reasoning and the open branch", () => {
    const chat = chatOf(openWebUi[0])
    expect(chat).toMatchObject({
      title: "Growing basil indoors",
      createdAt: 1717236000000,
      updatedAt: 1717236300000
    })
    expect(
      chat.messages.map(({ role, content, parent }) => [role, content, parent])
    ).toEqual([
      [
        "user",
        "How much light does basil need?\n\n[no file: `window-plan.pdf`]",
        null
      ],
      ["assistant", "About **six hours** of sun a day.", 0],
      ["user", "And water?", 1],
      ["assistant", "Water when the top of the soil is dry.", 2],
      ["user", "And how much water in winter?", 1],
      ["assistant", "Half as much as in summer.", 4]
    ])
    expect(chat.messages[1]).toMatchObject({
      thinking: "Basil is a sun plant.",
      model: "gardener:8b",
      timestamp: 1717236010000
    })
    expect(chat.leaf).toBe(5)
  })

  it("reads the flat list from before branches, and a chat saved on its own", () => {
    const flat = chatOf(openWebUi[1])
    expect(flat.messages.map(({ parent }) => parent)).toEqual([null, 0])
    const bare = chatOf(openWebUi[1].chat)
    expect(bare.messages).toEqual(flat.messages)
  })

  it("reads answers kept in output items, even with no role", () => {
    const chat = chatOf(
      history(
        {
          q: { role: "user", content: "Sum?", childrenIds: ["a"] },
          a: {
            parentId: "q",
            content: "",
            output: [
              {
                type: "reasoning",
                summary: [],
                content: [{ type: "output_text", text: "Adding." }]
              },
              { type: "function_call", name: "add" },
              { type: "function_call_output", output: [] },
              { type: "function_call", name: "secret", hidden: true },
              {
                type: "message",
                content: [
                  { type: "output_text", text: "It is " },
                  { type: "output_text", text: "4." }
                ]
              }
            ]
          }
        },
        "a"
      )
    )
    expect(chat.messages[1]).toMatchObject({
      role: "assistant",
      content: "It is 4.\n\n[no tool]",
      thinking: "Adding."
    })
    expect(chat.placeholders?.tool).toBe(1)
  })

  it("replaces tool calls, images and files with a note and counts them", () => {
    const chat = chatOf(
      history({
        q: {
          role: "user",
          content: [
            { type: "text", text: "Look" },
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64,AA" }
            }
          ],
          files: [
            { type: "image", url: "/api/v1/files/1" },
            { type: "file", file: { filename: "notes.txt" } },
            { type: "web_search" }
          ]
        },
        a: {
          parentId: "q",
          role: "assistant",
          content:
            '<details type="tool_calls" done="true" name="x"><summary>Ran</summary></details>Done ![Generated](/api/v1/files/9/content) and ![ok](https://pictures.test/a.png)'
        }
      })
    )
    expect(chat.messages[0].content).toBe(
      "Look\n\n[no image]\n\n[no file: `notes.txt`]"
    )
    expect(chat.messages[1].content).toBe(
      "Done  and ![ok](https://pictures.test/a.png)\n\n[no image]\n\n[no tool]"
    )
    expect(chat.placeholders).toMatchObject({ image: 3, file: 1, tool: 1 })
  })

  it("leaves a user's own details block and an unclosed one alone", () => {
    const own = '<details type="reasoning">mine</details>'
    const cut = 'Half <details type="reasoning">no end'
    const chat = chatOf(
      history({
        q: { role: "user", content: own },
        a: { parentId: "q", role: "assistant", content: cut }
      })
    )
    expect(chat.messages.map(({ content }) => content)).toEqual([own, cut])
  })

  it("leaves system messages out and keeps the thread whole", () => {
    const chat = chatOf(
      history({
        s: { role: "system", content: "You are strict." },
        q: { parentId: "s", role: "user", content: "Hi" }
      })
    )
    expect(chat.messages).toHaveLength(1)
    expect(chat.messages[0].parent).toBeNull()
  })

  it("survives damaged messages, wrong types and loops", () => {
    const chat = chatOf({
      id: 5,
      title: ["x"],
      created_at: "never",
      chat: {
        history: {
          currentId: 9,
          messages: {
            a: { parentId: "b", role: "user", content: "one", files: "none" },
            b: { parentId: "a", role: "assistant", content: "two", model: 4 },
            c: "not a message",
            d: { parentId: "gone", role: "user", content: { odd: true } },
            e: { parentId: "gone", role: "user", content: "three" }
          }
        }
      }
    })
    expect(chat.messages.map(({ content }) => content).sort()).toEqual([
      "one",
      "three",
      "two"
    ])
    expect(read({ id: "x", chat: null })).toBe("broken")
    expect(read(history({ a: 1, b: null }))).toBe("broken")
  })

  it("refuses a chat with too many messages", () => {
    const messages: Record<string, unknown> = {}
    for (let i = 0; i <= MAX_CHAT_NODES; i++) messages[i] = {}
    expect(read(history(messages))).toBe("too_large")
  })

  it("spends one pass on a message full of unclosed blocks", () => {
    const content = '<details type="reasoning"'.repeat(100_000)
    const started = performance.now()
    chatOf(history({ a: { role: "assistant", content } }))
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it("is told apart by content", () => {
    expect(isOpenWebUiChat(openWebUi[0])).toBe(true)
    expect(isOpenWebUiChat({ messages: [] })).toBe(true)
    for (const other of [{}, { mapping: {} }, { chat: null }, { chat: 5 }, []])
      expect(isOpenWebUiChat(other)).toBe(false)
  })
})
