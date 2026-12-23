import { RpcMethod } from "@ollama-client/contracts/rpc"
import { beforeEach, expect, it, vi } from "vitest"
import { RPC_METHOD_DEFINITIONS } from "@/protocol/rpc-registry"
import { generateBundledEmbedding } from "../client"

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock("@/protocol/extension-client", () => ({ extensionRpcClient: { call } }))
vi.mock("@/lib/persistence/client", () => ({
  ensurePersistenceHost: vi.fn().mockResolvedValue(undefined)
}))

beforeEach(() => {
  vi.stubGlobal("__FIREFOX_BG_OWNER__", false)
  call.mockReset().mockResolvedValue({ embedding: [1] })
})

it.each([
  ["a question", {}, { text: "hello" }],
  ["indexing", { background: true }, { text: "hello", background: true }]
])("tells the model host about %s", async (_name, options, request) => {
  await generateBundledEmbedding("hello", options)
  expect(call.mock.calls[0].slice(0, 2)).toEqual([
    RpcMethod.EmbeddingsNativeGenerate,
    request
  ])
  const { request: schema } =
    RPC_METHOD_DEFINITIONS[RpcMethod.EmbeddingsNativeGenerate]
  expect(schema.parse(request)).toEqual(request)
})
