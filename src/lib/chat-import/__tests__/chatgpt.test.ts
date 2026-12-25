import { describe, expect, it } from "vitest"
import chatgpt from "../../../../e2e/chromium/fixtures/chat-exports/chatgpt-conversations.json"
import { buildChat } from "../build-chat"
import { isChatGptChat, readChatGptChat } from "../chatgpt"
import { MAX_CHAT_NODES } from "../types"

const text = {
  untitled: "Untitled",
  placeholder: (kind: string, name?: string) =>
    `[no ${kind}${name ? `: ${name}` : ""}]`
}
const chatOf = (value: unknown) => {
  const exported = readChatGptChat(value)
  if (typeof exported === "string") throw new Error(exported)
  const built = buildChat(exported, text)
  if (!built) throw new Error("empty")
  return { ...built.chat, placeholders: built.placeholders }
}
const node = (
  parent: string | null,
  role: string,
  content: unknown,
  more: Record<string, unknown> = {}
) => ({
  parent,
  message: {
    author: { role },
    content:
      typeof content === "string"
        ? { content_type: "text", parts: [content] }
        : content,
    ...more
  }
})
const chat = (mapping: Record<string, unknown>, more = {}) =>
  chatOf({ title: "T", mapping, ...more })
const contents = (value: { messages: { content: string }[] }) =>
  value.messages.map(({ content }) => content)

describe("ChatGPT export", () => {
  it("keeps branches, dates, model and the open branch, and joins tool steps", () => {
    const door = chatOf(chatgpt[0])
    expect(
      door.messages.map(({ role, content, parent }) => [role, content, parent])
    ).toEqual([
      ["user", "How do I stop a door squeaking?", null],
      ["assistant", "Replace the whole door.", 0],
      ["assistant", "Rub a little candle wax on the hinge pins.", 0],
      ["user", "Is this the right hinge?\n\n[no image]", 2],
      [
        "assistant",
        "Yes, that is a butt hinge and the pin lifts out.\n\n[no tool]",
        3
      ]
    ])
    expect(door.title).toBe("Fixing a squeaky door")
    expect(door.createdAt).toBe(1717408800500)
    expect(door.messages[2]).toMatchObject({
      model: "gpt-4o",
      timestamp: 1717408850100
    })
    expect(door.leaf).toBe(4)
    expect(door.placeholders).toMatchObject({ image: 1, file: 0, tool: 1 })
  })

  it("reads exports with neither children nor recipients", () => {
    expect(contents(chatOf(chatgpt[1]))).toEqual([
      "Suggest a name for a small sailing boat",
      "Call it Second Wind."
    ])
  })

  it("keeps a branch that starts inside an answer", () => {
    const result = chat({
      q: node(null, "user", "Q"),
      step: node("q", "assistant", "Step"),
      one: node("step", "assistant", "One"),
      two: node("step", "assistant", "Two")
    })
    expect(
      result.messages.map(({ content, parent }) => [content, parent])
    ).toEqual([
      ["Q", null],
      ["Step", 0],
      ["One", 1],
      ["Two", 1]
    ])
  })

  it("leaves out system, hidden and bookkeeping messages", () => {
    const result = chat({
      sys: node(null, "system", "Be nice"),
      ctx: node("sys", "user", {
        content_type: "user_editable_context",
        user_profile: "private"
      }),
      hid: node("ctx", "user", "hidden", {
        metadata: { is_visually_hidden_from_conversation: true }
      }),
      q: node("hid", "user", "Seen"),
      recap: node("q", "assistant", {
        content_type: "reasoning_recap",
        content: "Thought for 5s"
      }),
      a: node("recap", "assistant", "Answer")
    })
    expect(contents(result)).toEqual(["Seen", "Answer"])
    expect(result.messages[1].parent).toBe(0)
  })

  it("puts reasoning beside the answer", () => {
    const result = chat({
      q: node(null, "user", "Q"),
      t: node("q", "assistant", {
        content_type: "thoughts",
        thoughts: [{ summary: "Plan", content: "Think it over" }]
      }),
      a: node("t", "assistant", "A")
    })
    expect(result.messages[1]).toMatchObject({
      content: "A",
      thinking: "Plan\n\nThink it over"
    })
  })

  it("keeps reasoning shared by two answers, and of an answer that was stopped", () => {
    const thoughts = (parent: string) =>
      node(parent, "assistant", {
        content_type: "thoughts",
        thoughts: [{ content: "Think it over" }]
      })
    const result = chat({
      q: node(null, "user", "Q"),
      t: thoughts("q"),
      one: node("t", "assistant", "One"),
      two: node("t", "assistant", "Two"),
      next: node("two", "user", "More?"),
      stopped: thoughts("next")
    })
    expect(
      result.messages.map(({ content, thinking, parent }) => [
        content,
        thinking,
        parent
      ])
    ).toEqual([
      ["Q", undefined, null],
      ["One", "Think it over", 0],
      ["Two", "Think it over", 0],
      ["More?", undefined, 2],
      ["", "Think it over", 3]
    ])
  })

  it("notes files, audio, drawn images, unknown content and a custom GPT", () => {
    const result = chat(
      {
        q: node(
          null,
          "user",
          {
            content_type: "multimodal_text",
            parts: [
              { content_type: "audio_asset_pointer" },
              { content_type: "hologram" },
              "Listen"
            ]
          },
          {
            metadata: { attachments: [{ id: "1", name: "tune.txt" }] }
          }
        ),
        call: node(
          "q",
          "assistant",
          { content_type: "code", text: "{}" },
          { recipient: "dalle" }
        ),
        drew: node("call", "tool", {
          content_type: "multimodal_text",
          parts: [{ content_type: "image_asset_pointer" }]
        })
      },
      { gizmo_id: "g-abc" }
    )
    expect(contents(result)).toEqual([
      "Listen\n\n[no file: `tune.txt`]\n\n[no other]",
      "[no image]\n\n[no tool]\n\n[no gpt]"
    ])
    expect(result.placeholders).toEqual({
      image: 1,
      file: 2,
      tool: 1,
      gpt: 1,
      other: 1
    })
    const project = chat(
      { q: node(null, "user", "Q"), a: node("q", "assistant", "A") },
      { gizmo_id: "g-p-123" }
    )
    expect(project.placeholders.gpt).toBe(0)
  })

  it("resolves citation and entity markers and drops the rest", () => {
    const marker = "\ue200cite\ue202turn0\ue201"
    const result = chat({
      a: node(
        null,
        "assistant",
        `One ${marker} two \ue200entity\ue202["city","Oslo"]\ue201 three \ue200x\ue201 four【3†source】 \ue203`,
        {
          metadata: {
            content_references: [
              { matched_text: marker, alt: "([site](https://a.test))" },
              { matched_text: 4 }
            ]
          }
        }
      )
    })
    expect(contents(result)).toEqual([
      "One ([site](https://a.test)) two Oslo three four"
    ])
  })

  it("links the cited pages when the export gives no text for them", () => {
    const marker = "\ue200cite\ue202turn0news1\ue201"
    const cited = (items: unknown[]) =>
      contents(
        chat({
          a: node(null, "assistant", `Rates fell ${marker}.`, {
            metadata: {
              content_references: [{ matched_text: marker, alt: null, items }]
            }
          })
        })
      )[0]
    expect(
      cited([
        { url: "https://news.test/a_(b)", attribution: "News [daily]" },
        { url: "https://www.other.test/c" },
        { url: "javascript:alert(1)", attribution: "Bad" }
      ])
    ).toBe(
      "Rates fell ([News daily](https://news.test/a_%28b%29), [other.test](https://www.other.test/c))."
    )
    expect(cited([])).toBe("Rates fell.")
  })

  it("leaves out the markup around web pictures", () => {
    const result = chat({
      a: node(
        null,
        "assistant",
        'Two mice:\n\n:::contextList\n【{"image_fetch": "Mouse A"}】\n**Mouse A**\n:::\n\n::: note'
      )
    })
    expect(contents(result)[0]).toBe("Two mice:\n\n**Mouse A**\n\n\n::: note")
  })

  it("keeps text the user typed that looks like that markup", () => {
    const typed =
      'Explain 【{"image_fetch": "x"}】 and 【1】\n:::contextList\na\n:::'
    const answer = 'It is 【{"name": "Ada"}】'
    const result = chat({
      a: node(null, "user", typed),
      b: node("a", "assistant", answer)
    })
    expect(contents(result)).toEqual([typed, answer])
  })

  it.each([
    [
      "a fenced block",
      'A:\n\n```js\n【{"image_fetch": "x"}】\n【3†source】\n```\n\nB'
    ],
    ["a list block in code", "~~~\n:::contextList\na\n:::\n~~~"],
    ["a fence left open", '```\n【{"image_fetch": "x"}】'],
    ["code in a line", 'Write `【{"image_fetch": "x"}】` or ``【3†a ` b】``.']
  ])("keeps %s in an answer as it is", (_name, answer) => {
    expect(contents(chat({ a: node(null, "assistant", answer) }))).toEqual([
      answer
    ])
  })

  it("still cleans an answer around its code", () => {
    const result = chat({
      a: node(
        null,
        "assistant",
        'Use `a`【3†source】 now.\n\n```\n【1】\n```\n:::contextList\n【{"image_fetch": "M"}】\n**M** `【2】`\n:::\nEnd【4†source】.'
      )
    })
    expect(contents(result)[0]).toBe(
      "Use `a` now.\n\n```\n【1】\n```\n**M** `【2】`\n\nEnd."
    )
  })

  it("survives loops, lost parents and wrong types", () => {
    const result = chat({
      a: node("b", "user", "one"),
      b: node("a", "assistant", "two"),
      c: "junk",
      d: { parent: 7, message: { author: "x" } },
      e: node("gone", "user", "three"),
      f: node("e", "assistant", { content_type: 5, parts: "x" })
    })
    expect(contents(result).sort()).toEqual(["one", "three", "two"])
    expect(readChatGptChat({ mapping: [] })).toBe("broken")
    expect(readChatGptChat({ mapping: null })).toBe("broken")
  })

  it("refuses a chat with too many messages", () => {
    const mapping: Record<string, unknown> = {}
    for (let i = 0; i <= MAX_CHAT_NODES; i++) mapping[i] = {}
    expect(readChatGptChat({ mapping })).toBe("too_large")
  })

  it("is told apart by content", () => {
    expect(isChatGptChat(chatgpt[0])).toBe(true)
    expect(isChatGptChat({ title: "x" })).toBe(false)
  })
})
