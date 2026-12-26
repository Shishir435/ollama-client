import { beforeEach, describe, expect, it } from "vitest"
import {
  chatInputStore,
  clearSentDraft,
  discardComposerDraft,
  isOpeningChat,
  newChatOpened,
  selectComposerDraft,
  whileOpeningChat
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

describe("typing while a new chat opens", () => {
  const openSlowly = () => {
    let finish = (_id: string) => {}
    let fail = (_error: Error) => {}
    const opening = whileOpeningChat(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve
          fail = reject
        })
    )
    return {
      opening,
      finish: (id: string) => finish(id),
      fail: () => fail(new Error("full"))
    }
  }
  beforeEach(() => {
    selectComposerDraft("old")
    chatInputStore.setState({
      input: "",
      stagedSummaryPage: undefined,
      hasStagedAttachments: false
    })
    /** Drafts parked by another test would show up in these chats. */
    for (const id of ["old", "new", "saved"]) discardComposerDraft(id)
  })

  it("takes the text along, and leaves none of it in the old chat", async () => {
    const { opening, finish } = openSlowly()
    chatInputStore.getState().setInput("for the new one")
    const mayAsk = newChatOpened()
    selectComposerDraft("new", true)
    finish("new")
    await opening

    expect(await mayAsk).toBe(true)
    expect(chatInputStore.getState().input).toBe("for the new one")
    expect(isOpeningChat()).toBe(false)
    selectComposerDraft("old")
    expect(chatInputStore.getState().input).toBe("")
  })

  it("keeps a draft the old chat already had, and drops the send", async () => {
    chatInputStore.getState().setInput("old draft")
    const { opening, finish } = openSlowly()
    const mayAsk = newChatOpened()
    selectComposerDraft("new", true)
    finish("new")
    await opening

    expect(await mayAsk).toBe(false)
    expect(chatInputStore.getState().input).toBe("")
    selectComposerDraft("old")
    expect(chatInputStore.getState().input).toBe("old draft")
  })

  it("never sends the old chat's files along", async () => {
    chatInputStore.setState({ hasStagedAttachments: true })
    const { finish } = openSlowly()
    const mayAsk = newChatOpened()
    finish("new")
    expect(await mayAsk).toBe(false)
  })

  it("leaves the text where it is when the chat cannot be created", async () => {
    const { opening, fail } = openSlowly()
    chatInputStore.getState().setInput("typed")
    const mayAsk = newChatOpened()
    fail()
    await expect(opening).rejects.toThrow("full")
    expect(await mayAsk).toBe(false)
    expect(chatInputStore.getState().input).toBe("typed")
    expect(isOpeningChat()).toBe(false)
  })

  it("takes nothing into a saved chat opened meanwhile", () => {
    const { finish } = openSlowly()
    chatInputStore.getState().setInput("typed")
    selectComposerDraft("saved")
    expect(chatInputStore.getState().input).toBe("")
    finish("new")
  })
})
