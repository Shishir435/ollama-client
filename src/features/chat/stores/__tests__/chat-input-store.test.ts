import { beforeEach, describe, expect, it } from "vitest"
import {
  chatInputStore,
  clearSentDraft,
  discardComposerDraft,
  selectComposerDraft
} from "../chat-input-store"

describe("chatInputStore", () => {
  beforeEach(() => {
    // Reset store to initial state
    chatInputStore.setState({ input: "", pendingChatSend: undefined })
  })

  it("should initialize with empty input", () => {
    const state = chatInputStore.getState()
    expect(state.input).toBe("")
  })

  it("should set input", () => {
    const { setInput } = chatInputStore.getState()
    setInput("Hello world")

    expect(chatInputStore.getState().input).toBe("Hello world")
  })

  it("should append input", () => {
    const { setInput, appendInput } = chatInputStore.getState()

    setInput("Hello")
    appendInput(" world")

    expect(chatInputStore.getState().input).toBe("Hello world")
  })

  it("should handle multiple appends", () => {
    const { appendInput } = chatInputStore.getState()

    appendInput("First")
    appendInput(" Second")
    appendInput(" Third")

    expect(chatInputStore.getState().input).toBe("First Second Third")
  })

  it("should replace input with setInput", () => {
    const { setInput } = chatInputStore.getState()

    setInput("Initial")
    setInput("Replaced")

    expect(chatInputStore.getState().input).toBe("Replaced")
  })

  it("queues and clears a one-time chat send", () => {
    const { queueChatSend, clearPendingChatSend } = chatInputStore.getState()

    queueChatSend("Test message")
    expect(chatInputStore.getState().pendingChatSend).toBe("Test message")

    clearPendingChatSend()
    expect(chatInputStore.getState().pendingChatSend).toBeUndefined()
  })

  it("claims handoffs once across consumers, releases failures, and bounds retained ids", () => {
    chatInputStore.setState({ selectionHandoffIds: [] })
    const { claimSelectionHandoff, releaseSelectionHandoff } =
      chatInputStore.getState()
    expect(claimSelectionHandoff("first")).toBe(true)
    expect(claimSelectionHandoff("first")).toBe(false)
    releaseSelectionHandoff("first")
    expect(claimSelectionHandoff("first")).toBe(true)
    for (let id = 0; id < 70; id++) claimSelectionHandoff(`handoff-${id}`)
    expect(chatInputStore.getState().selectionHandoffIds).toHaveLength(64)
    expect(claimSelectionHandoff("handoff-69")).toBe(false)
  })
})

describe("a drafted follow-up", () => {
  beforeEach(() => {
    chatInputStore.getState().dropAgentFollowUp()
  })

  const draft = () =>
    chatInputStore
      .getState()
      .draftFollowUp("Continue the browser task.", "run-7", "chat-1")

  it("rides on the drafted message sent to the chat it was drafted in", () => {
    draft()

    expect(
      chatInputStore
        .getState()
        .takeAgentFollowUpRunId(" Continue the browser task. ", "chat-1")
    ).toBe("run-7")
    expect(
      chatInputStore
        .getState()
        .takeAgentFollowUpRunId("Continue the browser task.", "chat-1")
    ).toBeUndefined()
  })

  /**
   * A draft edited into another request is a new request: following the old
   * card's run would inherit its record and the effects it committed.
   */
  it("follows nothing once the draft is repurposed", () => {
    draft()
    expect(
      chatInputStore
        .getState()
        .takeAgentFollowUpRunId("Find the cheapest plan instead", "chat-1")
    ).toBeUndefined()

    draft()
    expect(
      chatInputStore
        .getState()
        .takeAgentFollowUpRunId("Continue the browser task.", "chat-2")
    ).toBeUndefined()
  })
})

describe("per-chat text drafts", () => {
  it("keeps large unsent drafts in this panel and clears only the saved version", () => {
    const largeDraft = "文".repeat(10_000)
    const composer = chatInputStore.getState()
    selectComposerDraft(null)
    composer.setInput(largeDraft)
    selectComposerDraft("first")
    expect(chatInputStore.getState().input).toBe(largeDraft)
    selectComposerDraft("second")
    expect(chatInputStore.getState().input).toBe("")
    composer.setInput("other question")
    selectComposerDraft("first")
    expect(chatInputStore.getState().input).toBe(largeDraft)
    composer.appendInput("?")
    clearSentDraft("first", largeDraft)
    expect(chatInputStore.getState().input).toBe(largeDraft + "?")
    selectComposerDraft("second")
    clearSentDraft("first", largeDraft + "?")
    expect(chatInputStore.getState().input).toBe("other question")
    selectComposerDraft("first")
    expect(chatInputStore.getState().input).toBe("")
    discardComposerDraft("second")
    selectComposerDraft("second")
    expect(chatInputStore.getState().input).toBe("")
    selectComposerDraft(null)
  })

  it.each([
    { created: true, adoptedBy: "new-chat" },
    { created: false, adoptedBy: null }
  ])(
    "hands staged attachments only to a chat created from the empty composer ($created)",
    ({ created, adoptedBy }) => {
      selectComposerDraft(null)
      selectComposerDraft("new-chat", created)
      expect(chatInputStore.getState().draftAdoptedBy).toBe(adoptedBy)
      selectComposerDraft(null)
    }
  )
})

it("keeps a staged page with its chat's draft and never shows it in another", () => {
  const page = {
    id: "7",
    title: "Article",
    url: "https://a.test/",
    content: "Body"
  }
  selectComposerDraft("a")
  chatInputStore.setState({ stagedSummaryPage: page, input: "Summarize" })
  selectComposerDraft("b")
  expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
  selectComposerDraft("a")
  expect(chatInputStore.getState()).toMatchObject({
    stagedSummaryPage: page,
    input: "Summarize"
  })
  chatInputStore.setState({ stagedSummaryPage: undefined, input: "" })
  selectComposerDraft(null)
})

it("clears a sent page from its parked draft but keeps text typed since", () => {
  const sent = { id: "7", title: "Sent", url: "https://a.test/", content: "A" }
  const restaged = {
    id: "8",
    title: "New",
    url: "https://b.test/",
    content: "B"
  }
  selectComposerDraft("a")
  chatInputStore.setState({ stagedSummaryPage: sent, input: "Next question" })
  selectComposerDraft("b")
  clearSentDraft("a", "Summarize", sent)
  selectComposerDraft("a")
  expect(chatInputStore.getState()).toMatchObject({
    input: "Next question",
    stagedSummaryPage: undefined
  })
  chatInputStore.setState({ stagedSummaryPage: restaged, input: "Summarize" })
  selectComposerDraft("b")
  clearSentDraft("a", "Summarize", sent)
  selectComposerDraft("a")
  expect(chatInputStore.getState()).toMatchObject({
    input: "",
    stagedSummaryPage: restaged
  })
  chatInputStore.setState({ stagedSummaryPage: undefined, input: "" })
  selectComposerDraft(null)
})

it("keeps each chat's pending follow-up with its draft", () => {
  selectComposerDraft("a")
  const store = chatInputStore.getState()
  store.draftFollowUp("Continue", "run-a", "a")
  selectComposerDraft("b")
  store.draftFollowUp("Continue", "run-b", "b")
  expect(store.takeAgentFollowUpRunId("Continue", "a")).toBe("run-a")
  clearSentDraft("a", "Continue")
  expect(store.takeAgentFollowUpRunId("Continue", "b")).toBe("run-b")
  store.setInput("")
  selectComposerDraft(null)
})
