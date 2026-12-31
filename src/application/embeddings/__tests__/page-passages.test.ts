import { beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  embed: vi.fn(async () => [1, 0]),
  plan: vi.fn()
}))
vi.mock("@/lib/embeddings/embedding-strategy", async (original) => ({
  ...(await original<object>()),
  resolveEmbeddingPlan: mocks.plan
}))

import { clearEmbeddingCache } from "@/application/embeddings/embedding-service"
import { readPagePassages } from "../page-passages"

const route = (model: string, baseUrl: string) => ({
  providerId: "ollama",
  route: "shared-model",
  model,
  baseUrl,
  provider: {
    id: "ollama",
    config: { id: "ollama", name: "Ollama", baseUrl },
    embed: mocks.embed
  }
})
const HERE = "http://localhost:11434"

beforeEach(() => {
  mocks.embed.mockReset().mockResolvedValue([1, 0])
  clearEmbeddingCache()
})

it("reads the passages with a multilingual model on this computer", async () => {
  mocks.plan.mockResolvedValue({
    attempts: [route("embeddinggemma:300m", HERE)],
    maxChars: 2000
  })
  expect(await readPagePassages(["Teig", "Brot"])).toEqual({
    ok: true,
    route: expect.stringMatching(/embeddinggemma:300m.*localhost:11434/),
    embeddings: [
      [1, 0],
      [1, 0]
    ]
  })
})

it.each([
  ["on another computer", "embeddinggemma:300m", "http://192.168.1.9:11434"],
  ["in the cloud", "embeddinggemma:cloud", HERE],
  ["for English alone", "nomic-embed-text", HERE]
])("sends no page text to a model %s", async (_where, model, baseUrl) => {
  mocks.plan.mockResolvedValue({
    /** Nor to a route further down the list. */
    attempts: [route(model, baseUrl), route("bge-m3", HERE)],
    maxChars: 2000
  })
  expect(await readPagePassages(["Teig"])).toEqual({ ok: false })
  expect(mocks.embed).not.toHaveBeenCalled()
})

it("gives up when a passage cannot be read", async () => {
  mocks.plan.mockResolvedValue({
    attempts: [route("bge-m3", HERE)],
    maxChars: 2000
  })
  mocks.embed.mockRejectedValue(new Error("stopped"))
  expect(await readPagePassages(["Teig"])).toEqual({ ok: false })
})
