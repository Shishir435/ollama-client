import { describe, expect, it } from "vitest"
import { classifyQuery } from "../query-classifier"

describe("classifyQuery — factual intent", () => {
  it("classifies 'What is X' as factual", () => {
    const result = classifyQuery("What is machine learning?")
    expect(result.intent).toBe("factual")
    expect(result.confidence).toBe(0.8)
    expect(result.shouldUseRAG).toBe(true)
    expect(result.suggestedTopK).toBe(5)
    expect(result.suggestedMode).toBe("similarity")
  })

  it("classifies 'Who invented X' as factual", () => {
    expect(classifyQuery("Who invented the internet?").intent).toBe("factual")
  })

  it("classifies 'Define X' as factual", () => {
    expect(classifyQuery("Define recursion").intent).toBe("factual")
  })

  it("classifies 'Explain X' as factual", () => {
    expect(classifyQuery("Explain transformer architecture").intent).toBe(
      "factual"
    )
  })
})

describe("classifyQuery — procedural intent", () => {
  it("classifies 'How do I X' as procedural", () => {
    const result = classifyQuery("How do I deploy a Docker container?")
    expect(result.intent).toBe("procedural")
    expect(result.suggestedTopK).toBe(8)
    expect(result.suggestedMode).toBe("similarity")
  })

  it("classifies 'Steps to X' as procedural", () => {
    expect(classifyQuery("Steps to configure nginx").intent).toBe("procedural")
  })

  it("classifies 'Can I do X' as procedural", () => {
    expect(classifyQuery("Can I use TypeScript with React?").intent).toBe(
      "procedural"
    )
  })
})

describe("classifyQuery — comparison intent", () => {
  it("classifies 'X vs Y' as comparison", () => {
    const result = classifyQuery("React vs Vue performance")
    expect(result.intent).toBe("comparison")
    expect(result.suggestedTopK).toBe(10)
  })

  it("classifies 'X versus Y' as comparison", () => {
    expect(classifyQuery("Python versus JavaScript for ML").intent).toBe(
      "comparison"
    )
  })

  it("classifies 'difference between X and Y' as comparison", () => {
    expect(
      classifyQuery("Performance difference between REST and GraphQL").intent
    ).toBe("comparison")
  })
})

describe("classifyQuery — summarization intent", () => {
  it("classifies 'Summarize X' as summarization with full mode", () => {
    const result = classifyQuery("Summarize the conversation so far")
    expect(result.intent).toBe("summarization")
    expect(result.suggestedMode).toBe("full")
  })

  it("classifies 'tl;dr' as summarization", () => {
    expect(classifyQuery("tl;dr the document").intent).toBe("summarization")
  })

  it("classifies 'overview' as summarization", () => {
    expect(classifyQuery("overview of the project").intent).toBe(
      "summarization"
    )
  })
})

describe("classifyQuery — conversational intent", () => {
  it("classifies short follow-up as conversational without RAG when no history", () => {
    const result = classifyQuery("That sounds interesting")
    expect(result.intent).toBe("conversational")
    expect(result.shouldUseRAG).toBeFalsy()
  })

  it("uses RAG for conversational when chat history exists", () => {
    const history = [{ role: "user", content: "Tell me about embeddings" }]
    const result = classifyQuery("What about it?", history)
    expect(result.shouldUseRAG).toBe(true)
  })

  it("skips RAG for short casual chat even when history exists", () => {
    const history = [
      { role: "user", content: "yo" },
      { role: "assistant", content: "Hey! What's up?" }
    ]
    const result = classifyQuery("umm nothing much just chat", history)
    expect(result.intent).toBe("conversational")
    expect(result.shouldUseRAG).toBe(false)
    expect(result.suggestedTopK).toBe(0)
  })

  it("does not classify long questions as conversational", () => {
    const result = classifyQuery(
      "Can you explain this entire topic in great detail?"
    )
    expect(result.intent).not.toBe("conversational")
  })
})

describe("classifyQuery — exploratory default", () => {
  it("falls back to exploratory for unmatched queries", () => {
    const result = classifyQuery("Tell me about the history of computing")
    expect(result.intent).toBe("exploratory")
    expect(result.confidence).toBe(0.5)
    expect(result.suggestedTopK).toBe(8)
  })
})

describe("classifyQuery — entity extraction", () => {
  it("extracts capitalized proper nouns", () => {
    const result = classifyQuery("Tell me about React and Vue frameworks")
    expect(result.entities).toContain("React")
    expect(result.entities).toContain("Vue")
  })

  it("extracts camelCase technical terms", () => {
    const result = classifyQuery("Explain useState hook")
    expect(result.entities).toContain("useState")
  })

  it("extracts acronyms", () => {
    const result = classifyQuery("Compare RAG and NLP approaches")
    expect(result.entities).toContain("RAG")
    expect(result.entities).toContain("NLP")
  })

  it("deduplicates entities", () => {
    const result = classifyQuery("React vs React performance")
    const reactCount = result.entities.filter((e) => e === "React").length
    expect(reactCount).toBe(1)
  })
})

describe("classifyQuery — small talk", () => {
  it.each([
    "hi",
    "hey there!",
    "ok",
    "Ok, thanks",
    "thank you so much",
    "great, thanks for the help",
    "good morning",
    "lol 😂",
    "I'm bored",
    "nothing much, just chilling",
    "what's up"
  ])("searches nothing for %j", (message) => {
    expect(classifyQuery(message)).toMatchObject({
      shouldUseRAG: false,
      suggestedTopK: 0
    })
  })

  it.each([
    "ok what is the refund window",
    "great, now list the prices",
    "hi, summarize this page",
    "thanks. and who wrote it",
    "cool, compare the two plans",
    "hey find the contact email",
    "nice. how do I cancel",
    "not much detail in section 2, expand it",
    "okay translate the first paragraph",
    "no refunds after 30 days",
    "good reviews only"
  ])("still answers %j from the page and files", (message) => {
    expect(classifyQuery(message).suggestedTopK).toBeGreaterThan(0)
  })
})
