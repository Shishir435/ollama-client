import { describe, expect, it } from "vitest"
import { pickStartingModel } from "../starting-model"

const model = (name: string, size?: string, providerId = "ollama") => ({
  name,
  providerId,
  details: { parameter_size: size }
})

describe("pickStartingModel", () => {
  const models = [
    model("big", "70B"),
    model("small", "3.2B"),
    model("mid", "8B")
  ]

  it("keeps the model the user chose before when it is still listed", () => {
    expect(
      pickStartingModel(models, { providerId: "ollama", modelId: "mid" })?.name
    ).toBe("mid")
  })

  it("ignores a previous choice from another provider or one no longer listed", () => {
    expect(
      pickStartingModel(models, { providerId: "other", modelId: "mid" })?.name
    ).toBe("small")
    expect(
      pickStartingModel(models, { providerId: "ollama", modelId: "gone" })?.name
    ).toBe("small")
  })

  it("compares sizes across units", () => {
    expect(
      pickStartingModel([model("a", "1.5B"), model("b", "900M")])?.name
    ).toBe("b")
  })

  it("takes the first model when no size is reported", () => {
    expect(
      pickStartingModel([model("a", ""), model("b", undefined)])?.name
    ).toBe("a")
  })

  it("does not let an unsized model beat a sized one", () => {
    expect(pickStartingModel([model("a", ""), model("b", "7B")])?.name).toBe(
      "b"
    )
  })

  it("returns nothing for an empty list", () => {
    expect(pickStartingModel([])).toBeUndefined()
  })
})
