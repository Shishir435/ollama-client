import { beforeEach, describe, expect, it, vi } from "vitest"
import { readChatContextSwitch } from "@/application/context/chat-context-switches"
import { getContextOverrides } from "@/lib/repositories/chat-history"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"

vi.mock("@/lib/storage/setting-access", () => ({ readSetting: vi.fn() }))
vi.mock("@/lib/repositories/chat-history", () => ({
  getContextOverrides: vi.fn()
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }))

describe("readChatContextSwitch", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readSetting).mockResolvedValue(false as never)
    vi.mocked(getContextOverrides).mockResolvedValue({})
  })

  it.each([
    ["knowledge", SETTINGS.USE_RAG],
    ["tabs", SETTINGS.TABS_ACCESS],
    ["web", SETTINGS.WEB_SEARCH_ACTIVE]
  ] as const)(
    "falls back to the device default for %s when the chat chose nothing",
    async (key, setting) => {
      vi.mocked(readSetting).mockImplementation(
        async (descriptor) => (descriptor === setting) as never
      )
      expect(await readChatContextSwitch("s1", key)).toBe(true)
      expect(await readChatContextSwitch(undefined, key)).toBe(true)
    }
  )

  it("lets the chat's own choice beat the device default either way", async () => {
    vi.mocked(getContextOverrides).mockResolvedValue({
      knowledge: true,
      web: false
    })
    vi.mocked(readSetting).mockImplementation(
      async (descriptor) => (descriptor === SETTINGS.WEB_SEARCH_ACTIVE) as never
    )
    expect(await readChatContextSwitch("s1", "knowledge")).toBe(true)
    expect(await readChatContextSwitch("s1", "web")).toBe(false)
  })

  it("never lets a chat turn tab access on past the device permission", async () => {
    vi.mocked(getContextOverrides).mockResolvedValue({ tabs: true })
    expect(await readChatContextSwitch("s1", "tabs")).toBe(false)
    vi.mocked(readSetting).mockResolvedValue(true as never)
    vi.mocked(getContextOverrides).mockResolvedValue({ tabs: false })
    expect(await readChatContextSwitch("s1", "tabs")).toBe(false)
  })

  it("fails closed when the chat's choice cannot be read", async () => {
    vi.mocked(readSetting).mockResolvedValue(true as never)
    vi.mocked(getContextOverrides).mockRejectedValue(new Error("damaged"))
    expect(await readChatContextSwitch("s1", "knowledge")).toBe(false)
  })
})
