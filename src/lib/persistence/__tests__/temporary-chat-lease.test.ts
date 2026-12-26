import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import { handleTemporaryChatLease } from "../owner-host"
import {
  LEASE_GRACE_MS,
  leaseTemporaryChat,
  leasedChatId
} from "../temporary-chat-lease"

const connect = vi.hoisted(() => vi.fn())
vi.mock("@/lib/browser-api", () => ({ browser: { runtime: { connect } } }))
vi.mock("../client", () => ({ ensurePersistenceHost: async () => undefined }))

const posted: unknown[] = []
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror = null
  terminate = () => undefined
  postMessage({ id, request }: { id: number; request: unknown }) {
    posted.push(request)
    this.onmessage?.({ data: { id, ok: true } })
  }
}

type Port = Parameters<typeof handleTemporaryChatLease>[0]
const createPort = (
  name: string,
  url = "chrome-extension://test/panel.html"
) => {
  const listeners = new Set<() => void>()
  return {
    name,
    sender: { id: "test-extension-id", url },
    disconnect: vi.fn(),
    onDisconnect: {
      addListener: (listener: () => void) => listeners.add(listener)
    },
    drop: () => listeners.forEach((listener) => listener())
  }
}
const asPort = (port: ReturnType<typeof createPort>) => port as unknown as Port

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("Worker", FakeWorker)
  posted.length = 0
  connect.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("the database owner's side of a temporary chat", () => {
  const portName = (chatId: string) => `temporary-chat-lease/${chatId}`

  it("ends the chat once its panel has been gone for the grace period", async () => {
    const chatId = createTemporaryChatId()
    const port = createPort(portName(chatId))
    handleTemporaryChatLease(asPort(port))
    port.drop()
    await vi.advanceTimersByTimeAsync(LEASE_GRACE_MS - 1)
    expect(posted).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(posted).toEqual([{ op: "endTemporaryChat", chatId }])
  })

  it("keeps the chat when the same panel connects again in time", async () => {
    const chatId = createTemporaryChatId()
    const first = createPort(portName(chatId))
    handleTemporaryChatLease(asPort(first))
    first.drop()
    handleTemporaryChatLease(asPort(createPort(portName(chatId))))
    await vi.advanceTimersByTimeAsync(LEASE_GRACE_MS * 2)
    expect(posted).toEqual([])
  })

  it("takes no lease from a content script and ignores other ports", async () => {
    const chatId = createTemporaryChatId()
    const page = createPort(portName(chatId), "https://example.com/")
    Object.assign(page.sender, { tab: { id: 1 } })
    handleTemporaryChatLease(asPort(page))
    expect(page.disconnect).toHaveBeenCalledOnce()
    page.drop()
    await vi.advanceTimersByTimeAsync(LEASE_GRACE_MS)
    expect(posted).toEqual([])
    expect(leasedChatId("persistence-data-v1")).toBeUndefined()
    expect(leasedChatId(portName("saved-chat"))).toBeUndefined()
  })
})

describe("the panel's side of a temporary chat", () => {
  it("connects again after a dropped port, and not after letting go", async () => {
    const chatId = createTemporaryChatId()
    const ports = [createPort(""), createPort("")]
    connect.mockReturnValueOnce(ports[0]).mockReturnValueOnce(ports[1])

    const release = await leaseTemporaryChat(chatId)
    expect(leasedChatId(connect.mock.calls[0][0].name)).toBe(chatId)
    ports[0].drop()
    await vi.advanceTimersByTimeAsync(LEASE_GRACE_MS)
    expect(connect).toHaveBeenCalledTimes(2)

    release()
    expect(ports[1].disconnect).toHaveBeenCalledOnce()
    ports[1].drop()
    await vi.advanceTimersByTimeAsync(LEASE_GRACE_MS)
    expect(connect).toHaveBeenCalledTimes(2)
  })
})
