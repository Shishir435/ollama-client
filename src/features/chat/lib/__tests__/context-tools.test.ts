import { describe, expect, it, vi } from "vitest"
import {
  createPerSiteProfile,
  getMatchingPerSiteProfile,
  parsePerSiteProfileSettings
} from "@/lib/per-site-profiles"
import {
  textTokens,
  outputReserve,
  messageTokens,
  packChatRequest,
  IMAGE_TOKENS
} from "@/lib/prompt-budget"
import { isLocalModel } from "@/lib/workspaces/policy"
import { pagePassage, passageLink } from "../citation-passage"
import { compactBranch, compactConversation } from "../compact-conversation"
vi.mock("@/lib/repositories/chat-history", () => ({
  getMessageAncestorPage: async () => [
    { id: 1, role: "user", content: "First goal" }
  ]
}))

describe("context tools", () => {
  it("budgets UTF-8, images and the output reserve, but not hidden reasoning", () => {
    expect(textTokens("abcこんにちは🌳")).toBe(13)
    expect(outputReserve(2048)).toBe(512)
    expect(outputReserve(8192, 250)).toBe(250)
    const msg = { role: "user" as const, content: "hello" }
    expect(
      messageTokens(
        {
          ...msg,
          thinking: "abc",
          images: [
            {
              fileName: "image",
              mimeType: "image/png",
              size: 2,
              base64: "YQ==",
              imageId: "1"
            }
          ]
        },
        {}
      )
    ).toBe(messageTokens(msg, {}) + IMAGE_TOKENS)
  })
  it.each([
    ["Hindi", "क", 1.5],
    ["Russian", "д", 0.5],
    ["Chinese", "字", 1.5],
    ["Korean", "한", 1.5],
    ["Arabic", "م", 1.2],
    ["Telugu", "క", 2],
    ["Amharic, which has no measured cost", "ሀ", 3],
    ["emoji", "🌳", 4]
  ])("counts %s by what tokenizers charge for it", (_script, letter, cost) => {
    /** Rounding up can add one. */
    const extra = textTokens(letter.repeat(100)) - cost * 100
    expect(extra).toBeGreaterThanOrEqual(0)
    expect(extra).toBeLessThanOrEqual(1)
  })
  it.each([
    ["Hindi", "क", 6_000, 12_000],
    ["Chinese", "字", 6_000, 12_000],
    ["Russian", "д", 20_000, 30_000]
  ])(
    "sends a %s message that fits a 16K window and refuses one that does not",
    (_script, letter, fits, tooLong) => {
      const request = (length: number) => ({
        model: "m",
        messages: [{ role: "user" as const, content: letter.repeat(length) }]
      })
      expect(packChatRequest(request(fits), 16_384)).toEqual(request(fits))
      expect(() => packChatRequest(request(tooLong), 16_384)).toThrow(
        "exceeds the model context window"
      )
    }
  )
  it("leaves the too-long notice out of the compacted draft", () => {
    const summary = compactConversation(
      [
        { role: "user", content: "Plan a trip" },
        {
          role: "assistant",
          content: "This request exceeds the model context window.",
          error: {
            code: "OLC-CONTEXT-TOO-LARGE",
            messageKey: "chat.errors.request_context_limit"
          }
        }
      ],
      400
    )
    expect(summary).toBe("user: Plan a trip")
  })
  it("keeps the goal and recent turns within a budget without tool output", () => {
    const summary = compactConversation(
      [
        { role: "user", content: "Goal" },
        { role: "tool", content: "hidden" },
        { role: "assistant", content: "字".repeat(4000) },
        { role: "user", content: "Latest" }
      ],
      100
    )
    expect(summary).toMatch(/^user: Goal[\s\S]*user: Latest$/)
    expect(summary).not.toContain("hidden")
    expect(textTokens(summary)).toBeLessThanOrEqual(100)
  })
  it("marks the gap when middle messages do not fit", () => {
    const lines = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 ? ("assistant" as const) : ("user" as const),
      content: `message number ${i} ${"word ".repeat(40)}`
    }))
    const summary = compactConversation(lines, 80)
    expect(summary).toContain("[earlier messages omitted]")
    expect(summary.split("\n")[1]).toBe("[earlier messages omitted]")
    expect(textTokens(summary)).toBeLessThanOrEqual(80)
    expect(
      compactConversation([{ role: "user", content: "Only" }], 80)
    ).not.toContain("omitted")
  })
  it("includes unloaded ancestors on the selected branch", async () => {
    expect(
      await compactBranch(
        "chat",
        [{ id: 2, parentId: 1, role: "assistant", content: "Recent response" }],
        100
      )
    ).toContain("First goal")
  })
  it("encodes web text fragments and recognizes live tab ids", () => {
    expect(
      passageLink("https://example.org/#section", "two-word & phrase")
    ).toBe("https://example.org/#section:~:text=two%2Dword%20%26%20phrase")
    expect(passageLink("javascript:alert(1)", "phrase")).toBeUndefined()
    expect(pagePassage("Article", "one   two", "78")).toEqual({
      title: "Article",
      tabId: 78,
      texts: ["one two"]
    })
    expect(
      pagePassage("Tabs", "Context-1\nTitle: Title\nContent:\nPassage")
    ).toEqual({ title: "Title", texts: ["Passage"] })
  })
  it("restricts local pages to loopback endpoints without cloud tags", () => {
    const provider = { id: "ollama", baseUrl: "http://localhost:11434" }
    expect(isLocalModel(provider, "llama")).toBe(true)
    expect(isLocalModel(provider, "llama:cloud")).toBe(false)
    expect(isLocalModel(provider, "llama-cloud:latest")).toBe(false)
    expect(
      isLocalModel({ ...provider, baseUrl: "https://example.org" }, "llama")
    ).toBe(false)
    const profile = createPerSiteProfile({
      pattern: "example.org",
      localOnly: true
    })
    expect(
      getMatchingPerSiteProfile(
        "https://sub.example.org",
        parsePerSiteProfileSettings({ profiles: [profile] })
      )?.localOnly
    ).toBe(true)
  })
})
