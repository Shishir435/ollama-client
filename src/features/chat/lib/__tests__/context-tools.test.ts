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
  IMAGE_TOKENS
} from "@/lib/prompt-budget"
import { pagePassage, passageLink } from "../citation-passage"
import { compactBranch, compactConversation } from "../compact-conversation"
import { acceptsLocalPages } from "../temporary-chat"
vi.mock("@/lib/repositories/chat-history", () => ({
  getMessageAncestorPage: async () => [
    { id: 1, role: "user", content: "First goal" }
  ]
}))

describe("context tools", () => {
  it("budgets UTF-8, images, hidden reasoning and the output reserve", () => {
    expect(textTokens("abcこんにちは🌳")).toBe(20)
    expect(outputReserve(2048)).toBe(512)
    expect(outputReserve(8192, 250)).toBe(250)
    const msg = { role: "user" as const, content: "hello" }
    expect(
      messageTokens({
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
      })
    ).toBeGreaterThan(messageTokens(msg) + IMAGE_TOKENS)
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
      text: "one two"
    })
    expect(
      pagePassage("Tabs", "Context-1\nTitle: Title\nContent:\nPassage")
    ).toEqual({ title: "Title", text: "Passage" })
  })
  it("restricts local pages to loopback endpoints without cloud tags", () => {
    const provider = { id: "ollama", baseUrl: "http://localhost:11434" }
    expect(acceptsLocalPages(provider, "llama")).toBe(true)
    expect(acceptsLocalPages(provider, "llama:cloud")).toBe(false)
    expect(acceptsLocalPages(provider, "llama-cloud:latest")).toBe(false)
    expect(
      acceptsLocalPages(
        { ...provider, baseUrl: "https://example.org" },
        "llama"
      )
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
