import { describe, expect, it } from "vitest"
import { chatModelsOnly } from "../chat-models"

describe("chatModelsOnly", () => {
  it("drops models typed or named as embedding models", () => {
    const kept = chatModelsOnly([
      { name: "qwen3:8b" },
      { name: "all-minilm" },
      { name: "custom", capabilityHints: { modelType: "Embedding" } },
      { name: "llama3.2" }
    ])
    expect(kept.map((model) => model.name)).toEqual(["qwen3:8b", "llama3.2"])
  })
})
