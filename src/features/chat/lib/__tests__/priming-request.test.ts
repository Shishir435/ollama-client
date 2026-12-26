import { ModelsPrimePromptRequestSchema } from "@ollama-client/contracts/model-rpc"
import { describe, expect, it } from "vitest"
import { attachedPages } from "../page-documents"
import { primingRequest } from "../priming-request"

const state: Parameters<typeof primingRequest>[0] = {
  busy: false,
  config: {
    selectedModel: "llama3",
    selectedModelRef: { providerId: "ollama", modelId: "llama3" },
    selectionConflictModel: null,
    memoryEnabled: true,
    maxTabContextChars: 1000,
    maxRagContextChars: 2000,
    groundedOnlyMode: false
  },
  sessionId: "s",
  messages: [
    { id: 1, role: "user", content: "a" },
    { id: 2, role: "assistant", content: "b" }
  ],
  hasAttachments: false,
  hasPageRules: false,
  pages: {
    documents: [{ id: "7", title: "Page", content: "Body" }],
    text: "Title: Page\nContent:\nBody"
  }
}

describe("primingRequest", () => {
  it("names saved messages and carries a short page", () => {
    const request = primingRequest(state)
    expect(request).toMatchObject({
      messageIds: [1, 2],
      page: { documents: [{ content: "Body" }] }
    })
    expect(ModelsPrimePromptRequestSchema.safeParse(request).success).toBe(true)
  })

  it.each([
    ["a long page", { pages: { ...state.pages, text: "x".repeat(9000) } }],
    ["pages while a site rule restricts some", { hasPageRules: true }]
  ])("leaves out %s", (_name, change) => {
    const request = primingRequest({ ...state, ...change })
    expect(request?.messageIds).toEqual([1, 2])
    expect(request?.page).toBeUndefined()
  })

  it.each([
    ["an answer is running", { busy: true }],
    ["files are attached", { hasAttachments: true }],
    [
      "a message is not saved yet",
      { messages: [{ role: "user" as const, content: "a" }] }
    ],
    [
      "no model is chosen",
      { config: { ...state.config, selectedModelRef: null } }
    ]
  ])("reads nothing ahead when %s", (_name, change) => {
    expect(primingRequest({ ...state, ...change })).toBeNull()
  })
})

describe("attachedPages", () => {
  const staged = {
    id: "7",
    title: "Page",
    url: "https://a.example",
    content: "Staged"
  }
  it("takes a summarized page once when its tab is selected too", () => {
    const other = { id: "8", title: "Other", content: "Second" }
    const pages = attachedPages(
      staged,
      [{ id: "7", title: "Page", content: "Tab" }, other],
      "old"
    )
    expect(pages.documents.map((page) => page.content)).toEqual([
      "Staged",
      "Second"
    ])
    expect(pages.text).toBe(
      "Title: Page\nContent:\nStaged\n\n---\n\nContext-1\nTitle: Other\nContent:\nSecond"
    )
  })
})
