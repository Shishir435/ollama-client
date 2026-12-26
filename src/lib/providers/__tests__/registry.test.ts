import { describe, expect, it } from "vitest"
import {
  getProviderDisplayName,
  getProviderMeta,
  isBetaProvider
} from "../registry"
import { ProviderId } from "../types"

describe("getProviderMeta", () => {
  it("describes the default provider when no id is given", () => {
    expect(getProviderMeta().id).toBe(ProviderId.OLLAMA)
    expect(getProviderDisplayName("")).toBe("Ollama")
  })

  it("shows a custom provider under the name its owner gave it", () => {
    expect(getProviderDisplayName("custom:1", "Home server")).toBe(
      "Home server"
    )
    expect(getProviderDisplayName("custom:1")).toBe("Local Provider")
    expect(isBetaProvider("custom:1")).toBe(true)
  })

  it("falls back to a generic entry for an id nobody knows", () => {
    expect(getProviderMeta("gone")).toMatchObject({
      id: "unknown",
      displayName: "Local Provider"
    })
  })
})
