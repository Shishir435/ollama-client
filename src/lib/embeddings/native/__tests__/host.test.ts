import {
  RPC_PROTOCOL_VERSION,
  RPC_REQUEST_MESSAGE_TYPE,
  RpcMethod
} from "@ollama-client/contracts/rpc"
import { beforeEach, expect, it, vi } from "vitest"
import { registerNativeEmbeddingHost } from "../host"

const { generate, rank } = vi.hoisted(() => ({
  generate: vi.fn(),
  rank: vi.fn()
}))
vi.mock("../worker-client", () => ({
  generateInNativeWorker: generate,
  rankInNativeWorker: rank
}))
vi.mock("@/lib/persistence/host-authorization", () => ({
  isTrustedPersistenceSender: (sender: { trusted: boolean }) => sender.trusted
}))

type Listener = (
  message: unknown,
  sender: unknown,
  respond: (reply: unknown) => void
) => boolean
let listener: Listener
const ask = (method: string, request: unknown, trusted = true) =>
  new Promise((resolve) => {
    const message = {
      type: RPC_REQUEST_MESSAGE_TYPE,
      version: RPC_PROTOCOL_VERSION,
      requestId: crypto.randomUUID(),
      method,
      request
    }
    if (!listener(message, { trusted }, resolve)) resolve("not answered")
  })

beforeEach(() => {
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      getURL: () => "chrome-extension://test/",
      onMessage: {
        addListener: (added: Listener) => {
          listener = added
        }
      }
    }
  })
  registerNativeEmbeddingHost()
  generate.mockReset().mockResolvedValue(Array(384).fill(0.5))
  rank.mockReset().mockResolvedValue([1.5, -2])
})

it("answers for both bundled models", async () => {
  expect(
    await ask(RpcMethod.EmbeddingsNativeGenerate, { text: "hello" })
  ).toMatchObject({ ok: true, result: { embedding: expect.any(Array) } })
  expect(
    await ask(RpcMethod.EmbeddingsNativeRank, {
      query: "q",
      passages: ["a", "b"],
      budgetMs: 2000
    })
  ).toMatchObject({ ok: true, result: { scores: [1.5, -2] } })
  expect(rank).toHaveBeenCalledWith("q", ["a", "b"], {
    signal: expect.any(AbortSignal),
    budgetMs: 2000
  })
})

it("refuses a malformed request, and ignores other methods and senders", async () => {
  const request = { query: "q", passages: ["a"], budgetMs: 2000 }
  expect(
    await ask(RpcMethod.EmbeddingsNativeRank, { ...request, passages: [] })
  ).toMatchObject({ ok: false, error: { status: 400 } })
  expect(await ask(RpcMethod.ProvidersList, {})).toBe("not answered")
  expect(await ask(RpcMethod.EmbeddingsNativeRank, request, false)).toBe(
    "not answered"
  )
  expect(rank).not.toHaveBeenCalled()
})

it("reports a failure as one that can be retried", async () => {
  rank.mockRejectedValue(new Error("no memory"))
  expect(
    await ask(RpcMethod.EmbeddingsNativeRank, {
      query: "q",
      passages: ["a"],
      budgetMs: 2000
    })
  ).toMatchObject({ ok: false, error: { status: 503, retryable: true } })
})
