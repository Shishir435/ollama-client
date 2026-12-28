import { describe, expect, it } from "vitest"
import {
  DEFAULT_SELECTION_ACTION_IDS,
  getSelectionAction,
  SELECTION_ACTIONS
} from "../actions"
import { buildSelectionActionPrompt } from "../prompt-builder"
import type { SelectionActionId, SelectionPayload } from "../types"

const selection: SelectionPayload = {
  selectedText: "Ollama Client keeps text local.",
  pageUrl: "https://example.com/page?token=secret#frag",
  pageTitle: "Example",
  selectionType: "plain-text",
  canReplace: false,
  canInsert: false
}

describe("selection action prompt builder", () => {
  it("preserves the previous result's language during a follow-up refinement", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "summarize",
      selection,
      refinement: {
        previousResult: "Résumé en français.",
        instruction: "Make it shorter"
      }
    })
    expect(prompt.messages[3].content).toContain(
      "Keep the previous result's language"
    )
    expect(prompt.messages[3].content).not.toContain(
      "same language as the selected text"
    )
  })
  it("refines the previous response while retaining the original selection and language requirements", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "translate-english",
      selection,
      refinement: {
        previousResult: "Previous English result",
        instruction: "Make it shorter"
      }
    })
    expect(prompt.messages).toHaveLength(4)
    expect(prompt.messages[1].content).toContain(selection.selectedText)
    expect(prompt.messages[2]).toEqual({
      role: "assistant",
      content: "Previous English result"
    })
    expect(prompt.messages[3].content).toContain("Make it shorter")
    expect(prompt.messages[3].content).toContain("Output in English")
  })
  it("explains a word by the text around it, and only for Explain", () => {
    const near = { ...selection, surroundingText: "Shares vest after a cliff." }
    const { messages } = buildSelectionActionPrompt({
      actionId: "explain",
      selection: near
    })
    const explain = messages[1].content
    expect(messages[0].content).toContain(
      "not present in the selected text or the text around it."
    )
    expect(explain).toContain("Shares vest after a cliff.")
    expect(explain).toContain("where it stands on this page")
    const summarize = buildSelectionActionPrompt({
      actionId: "summarize",
      selection: near
    }).messages[1].content
    expect(summarize).not.toContain("Shares vest after a cliff.")
  })
  it("registers expected v1 actions", () => {
    expect(SELECTION_ACTIONS.map((action) => action.id)).toEqual([
      "summarize",
      "rewrite",
      "shorten",
      "fix-grammar",
      "explain",
      "action-items",
      "translate-english",
      "custom"
    ])
  })

  it("builds local plain-text prompts around selected text", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "summarize",
      selection
    })

    expect(prompt.messages).toHaveLength(2)
    expect(prompt.messages[0].content).toContain("private local AI assistant")
    expect(prompt.messages[1].content).toContain("Action: Summarize")
    expect(prompt.messages[1].content).toContain(selection.selectedText)
    expect(prompt.messages[1].content).toContain("Return plain text only")
    expect(prompt.messages[1].content).toContain("Do not invent facts")
  })

  it("uses custom instruction only for custom action", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "custom",
      selection,
      customInstruction: "Make this more polite."
    })

    expect(prompt.messages[1].content).toContain("Make this more polite.")
  })

  it("preserves configured language instructions", () => {
    const prompt = buildSelectionActionPrompt(
      {
        actionId: "custom",
        selection: {
          ...selection,
          selectedText: "Das ist ein deutscher Text."
        },
        customInstruction: "Fasse den Text kurz zusammen."
      },
      "Antworte immer auf Deutsch."
    )

    expect(prompt.messages[0].content).toContain("Antworte immer auf Deutsch.")
    expect(prompt.messages[1].content).toContain(
      "Follow any output language requested"
    )
    expect(prompt.messages[1].content).toContain(
      "Fasse den Text kurz zusammen."
    )
  })

  it("keeps translate-to-English explicit", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "translate-english",
      selection: { ...selection, selectedText: "Guten Morgen." }
    })

    expect(prompt.messages[1].content).toContain("Output in English.")
  })

  it("ignores customInstruction for non-custom actions", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "shorten",
      selection,
      customInstruction: "This should be ignored."
    })

    expect(prompt.messages[1].content).not.toContain("This should be ignored.")
    expect(prompt.messages[1].content).toContain("Action: Shorten")
  })

  it("uses 'Untitled' when pageTitle is empty", () => {
    const prompt = buildSelectionActionPrompt({
      actionId: "explain",
      selection: { ...selection, pageTitle: "" }
    })
    expect(prompt.messages[1].content).toContain("Page title: Untitled")
  })
})

describe("page URL disclosure", () => {
  const pageUrlLine = (actionId: SelectionActionId) =>
    buildSelectionActionPrompt({ actionId, selection })
      .messages[1].content.split("\n")
      .find((line) => line.startsWith("Page URL:"))

  it.each(["summarize", "explain", "action-items", "custom"] as const)(
    "sends only origin and path for %s",
    (actionId) => {
      expect(pageUrlLine(actionId)).toBe("Page URL: https://example.com/page")
    }
  )

  it.each(["rewrite", "shorten", "fix-grammar", "translate-english"] as const)(
    "omits the page URL for %s but keeps the title",
    (actionId) => {
      const content = buildSelectionActionPrompt({ actionId, selection })
        .messages[1].content
      expect(content).not.toContain("example.com")
      expect(content).toContain("Page title: Example")
    }
  )

  it("never sends a query or fragment even if the payload carries one", () => {
    const content = buildSelectionActionPrompt({
      actionId: "summarize",
      selection
    }).messages[1].content
    expect(content).not.toContain("secret")
    expect(content).not.toContain("frag")
  })

  it("omits a non-web address", () => {
    const content = buildSelectionActionPrompt({
      actionId: "summarize",
      selection: { ...selection, pageUrl: "file:///Users/me/notes.html?x=1" }
    }).messages[1].content
    expect(content).not.toContain("Page URL")
  })
})

describe("translate target language", () => {
  it("names the requested language in the instruction and requirement", () => {
    const content = buildSelectionActionPrompt(
      { actionId: "translate-english", selection },
      undefined,
      { targetLanguage: "Japanese" }
    ).messages[1].content
    expect(content).toContain("Action: Translate\n")
    expect(content).toContain("into Japanese")
    expect(content).toContain("Output in Japanese.")
    expect(content).not.toContain("English")
  })

  it("carries the target through a refinement", () => {
    const prompt = buildSelectionActionPrompt(
      {
        actionId: "translate-english",
        selection,
        refinement: { previousResult: "日本語", instruction: "Shorter" }
      },
      undefined,
      { targetLanguage: "Japanese" }
    )
    expect(prompt.messages[3].content).toContain("Output in Japanese.")
  })
})

describe("getSelectionAction", () => {
  it("returns correct definition for every registered action", () => {
    for (const id of DEFAULT_SELECTION_ACTION_IDS) {
      const action = getSelectionAction(id)
      expect(action.id).toBe(id)
      expect(action.label).toBeTruthy()
      expect(action.shortLabel).toBeTruthy()
      expect(action.instruction).toBeTruthy()
    }
  })

  it("falls back to first action (summarize) for unknown id", () => {
    const action = getSelectionAction("nonexistent" as never)
    expect(action.id).toBe("summarize")
  })
})
