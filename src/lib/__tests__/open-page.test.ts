import { beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ settings: vi.fn(), override: vi.fn() }))
vi.mock("@/lib/tools/tool-model-overrides", () => ({
  getEffectiveToolFamilySettings: mocks.settings,
  getToolModelOverride: mocks.override
}))

import { readsOpenPage } from "../open-page"

const own = { id: "ollama", baseUrl: "http://localhost:11434" }

beforeEach(() => {
  mocks.settings.mockResolvedValue({
    enabled: true,
    families: { browser: true }
  })
  mocks.override.mockResolvedValue(undefined)
})

it("offers the page to a model of the user's own that cannot ask for it", async () => {
  expect(await readsOpenPage(own, "gemma2", false)).toBe(true)
  expect(await readsOpenPage(own, "gemma4", true)).toBe(false)
})

it("never sends it to a cloud model by itself", async () => {
  expect(await readsOpenPage(own, "gemma2:cloud", false)).toBe(false)
  expect(
    await readsOpenPage(
      { id: "openai", baseUrl: "https://api.example.org/v1" },
      "gemma2",
      false
    )
  ).toBe(false)
})

it.each([
  ["tools are off", { enabled: false, families: { browser: true } }, undefined],
  [
    "browser tools are off",
    { enabled: true, families: { browser: false } },
    undefined
  ],
  [
    "the model asks for tools in its text",
    { enabled: true, families: { browser: true } },
    { nonNativeToolFallback: true }
  ]
])("stays out when %s", async (_, settings, override) => {
  mocks.settings.mockResolvedValue(settings)
  mocks.override.mockResolvedValue(override)
  expect(await readsOpenPage(own, "gemma2", false)).toBe(false)
})
