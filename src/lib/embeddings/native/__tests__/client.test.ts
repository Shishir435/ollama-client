import { RpcMethod } from "@ollama-client/contracts/rpc"
import { beforeEach, expect, it, vi } from "vitest"
import { RPC_METHOD_DEFINITIONS } from "@/protocol/rpc-registry"
import { generateBundledEmbedding, rankWithBundledModel } from "../client"

const { call, readSetting } = vi.hoisted(() => ({
  call: vi.fn(),
  readSetting: vi.fn()
}))
vi.mock("@/lib/storage/setting-access", () => ({ readSetting }))
vi.mock("@/protocol/extension-client", () => ({ extensionRpcClient: { call } }))
vi.mock("@/lib/persistence/client", () => ({
  ensurePersistenceHost: vi.fn().mockResolvedValue(undefined)
}))

beforeEach(() => {
  vi.stubGlobal("__FIREFOX_BG_OWNER__", false)
  readSetting.mockReset().mockResolvedValue(0)
  call.mockReset().mockResolvedValue({ embedding: [1] })
})

it.each([
  ["a question", {}, 0, { text: "hello" }],
  ["indexing", { background: true }, 0, { text: "hello", background: true }],
  ["the workers the user picked", {}, 4, { text: "hello", workers: 4 }]
])(
  "tells the model host about %s",
  async (_name, options, workers, request) => {
    readSetting.mockResolvedValue(workers)
    await generateBundledEmbedding("hello", options)
    expect(call.mock.calls[0].slice(0, 2)).toEqual([
      RpcMethod.EmbeddingsNativeGenerate,
      request
    ])
    const { request: schema } =
      RPC_METHOD_DEFINITIONS[RpcMethod.EmbeddingsNativeGenerate]
    expect(schema.parse(request)).toEqual(request)
  }
)

it("asks the model host to rank, with the workers the user picked", async () => {
  readSetting.mockResolvedValue(3)
  call.mockResolvedValue({ scores: [2, 1] })
  expect(
    await rankWithBundledModel("q", ["a", "b"], { budgetMs: 2000 })
  ).toEqual([2, 1])
  const [method, request] = call.mock.calls[0]
  expect(method).toBe(RpcMethod.EmbeddingsNativeRank)
  expect(request).toEqual({
    query: "q",
    passages: ["a", "b"],
    budgetMs: 2000,
    workers: 3
  })
  expect(
    RPC_METHOD_DEFINITIONS[method as RpcMethod].request.parse(request)
  ).toEqual(request)
})
