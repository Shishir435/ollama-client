import { describe, expect, it } from "vitest"
import { describeConnectionOutcome } from "../connection-outcome"

describe("describeConnectionOutcome", () => {
  it.each([
    [{ modelCount: 3, isOllama: true }, "ready", true, "ready_detail"],
    [
      { modelCount: 2, modelListSupported: false, isOllama: false },
      "ready-manual",
      true,
      "ready_manual_detail"
    ],
    [{ modelCount: 0, isOllama: true }, "no-models", false, "no_models_pull"],
    [
      { modelCount: 1, chatModelCount: 0, isOllama: true },
      "no-models",
      false,
      "no_models_pull"
    ],
    [
      { modelCount: 0, modelListSupported: false, isOllama: false },
      "no-models",
      false,
      "no_models_add_ids"
    ]
  ])("maps %j", (input, kind, ready, detail) => {
    expect(describeConnectionOutcome(input)).toMatchObject({
      kind,
      ready,
      detailKey: `onboarding.outcome.${detail}`
    })
  })
})
