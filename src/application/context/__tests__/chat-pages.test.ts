import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { identifyPage } from "@/lib/page-identity"
import { getUsedPages } from "@/lib/repositories/turn-runs"
import {
  classifyTabAccess,
  requestPageContentWithRecovery
} from "@/lib/tools/internal/tab-utils"
import type { BuildRagContextOptions } from "../build-context"
import {
  readChatContextSwitch,
  readStoppedPages
} from "../chat-context-switches"
import { findChatPages, pagesStillAllowed } from "../chat-pages"

vi.mock("@/lib/browser-api", () => ({ browser: { tabs: { get: vi.fn() } } }))
vi.mock("@/lib/repositories/turn-runs", () => ({ getUsedPages: vi.fn() }))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  classifyTabAccess: vi.fn(),
  requestPageContentWithRecovery: vi.fn()
}))
vi.mock("../chat-context-switches", () => ({
  readChatContextSwitch: vi.fn(),
  readStoppedPages: vi.fn()
}))

const URL = "https://news.example/krill"
type Tab = { url?: string; title?: string; incognito?: boolean }
let tabs: Record<number, Tab>

const used = async (id: string, url = URL, title = "Krill") => ({
  id,
  title,
  revision: "r",
  page: await identifyPage("chat-1", { url, title })
})

const options = (
  overrides: Partial<BuildRagContextOptions> = {}
): BuildRagContextOptions => ({
  rawInput: "how large is the population?",
  messages: [
    { role: "user", content: "Summarize this page", id: 1 },
    { role: "assistant", content: "It is about krill.", id: 2 }
  ],
  hasTabContext: false,
  contextText: "",
  tabDocuments: [],
  memoryEnabled: false,
  groundedOnlyMode: false,
  maxTabContextChars: 1000,
  maxRagContextChars: 2000,
  selectedModel: "test",
  selectedModelRef: null,
  retrievalPolicy: {
    sessionId: "chat-1",
    memoryEnabled: false,
    ragEnabled: true,
    groundedOnlyMode: false,
    fileIds: []
  },
  ...overrides
})
const pagesFor = async (overrides?: Partial<BuildRagContextOptions>) =>
  (await (await findChatPages(options(overrides)))?.()) ?? []

beforeEach(async () => {
  vi.resetAllMocks()
  tabs = { 7: { url: URL, title: "Krill" } }
  vi.mocked(browser.tabs.get).mockImplementation(async (id) => {
    if (!tabs[id]) throw new Error("No tab")
    return tabs[id] as never
  })
  vi.mocked(getUsedPages).mockResolvedValue([await used("7")])
  vi.mocked(classifyTabAccess).mockResolvedValue("ok")
  vi.mocked(readChatContextSwitch).mockResolvedValue(true)
  vi.mocked(readStoppedPages).mockResolvedValue([])
  vi.mocked(requestPageContentWithRecovery).mockImplementation(async (id) => ({
    success: true,
    title: tabs[id].title,
    html: `text of ${tabs[id].url}`
  }))
})

describe("pages a chat already used", () => {
  it("are read again while their tab still shows them", async () => {
    expect(await pagesFor()).toEqual([
      {
        id: "7",
        title: "Krill",
        content: `text of ${URL}`,
        page: await identifyPage("chat-1", { url: URL, title: "Krill" })
      }
    ])
    expect(getUsedPages).toHaveBeenCalledWith("chat-1", 2)
    expect(requestPageContentWithRecovery).toHaveBeenCalledWith(
      7,
      "read",
      expect.objectContaining({ expectedUrl: URL, alreadyScrolled: true })
    )
  })

  it.each<[string, Tab | undefined]>([
    ["was closed", undefined],
    ["moved to another page", { url: "https://bank.example/", title: "Bank" }],
    ["moved to another query", { url: `${URL}?page=2`, title: "Krill" }],
    ["now shows another route", { url: `${URL}#/other`, title: "Krill" }],
    ["is private", { url: URL, title: "Krill", incognito: true }],
    ["hides its address", { title: "Krill" }]
  ])("are left alone when the tab %s", async (_name, tab) => {
    if (tab) tabs[7] = tab
    else delete tabs[7]
    expect(await findChatPages(options())).toBeUndefined()
    expect(requestPageContentWithRecovery).not.toHaveBeenCalled()
  })

  it("survive a jump to a heading", async () => {
    tabs[7] = { url: `${URL}#Population`, title: "Krill" }
    expect(await pagesFor()).toHaveLength(1)
  })

  it.each(["excluded", "restricted"] as const)(
    "are not read once the site is %s",
    async (access) => {
      vi.mocked(classifyTabAccess).mockResolvedValue(access as never)
      expect(await findChatPages(options())).toBeUndefined()
    }
  )

  it("are not read when the chat's Page switch is off", async () => {
    vi.mocked(readChatContextSwitch).mockResolvedValue(false)
    expect(await findChatPages(options())).toBeUndefined()
    expect(readChatContextSwitch).toHaveBeenCalledWith("chat-1", "tabs")
  })

  it("are not read after the user unticked them, in any tab", async () => {
    const { page } = await used("7")
    vi.mocked(readStoppedPages).mockResolvedValue([page])
    tabs[8] = { url: `${URL}#Population`, title: "Krill" }
    vi.mocked(getUsedPages).mockResolvedValue([
      await used("8"),
      await used("7")
    ])
    expect(await findChatPages(options())).toBeUndefined()
    expect(readStoppedPages).toHaveBeenCalledWith("chat-1")
    expect(requestPageContentWithRecovery).not.toHaveBeenCalled()
  })

  it("stay readable when another page was unticked", async () => {
    const { page } = await used("7", "https://news.example/cod", "Cod")
    vi.mocked(readStoppedPages).mockResolvedValue([page])
    expect(await pagesFor()).toHaveLength(1)
  })

  it("are not read when the choices cannot be", async () => {
    vi.mocked(readStoppedPages).mockRejectedValue(new Error("damaged"))
    expect(await findChatPages(options())).toBeUndefined()
  })

  it.each<[string, Partial<BuildRagContextOptions>]>([
    ["a page of its own", { hasTabContext: true }],
    [
      "a file",
      { files: [{ text: "a", metadata: { fileName: "a", fileId: "f1" } }] }
    ],
    [
      "a chosen knowledge set",
      {
        retrievalPolicy: {
          ...options().retrievalPolicy!,
          knowledgeSetId: "set-1"
        }
      }
    ],
    ["no earlier message", { messages: [] }]
  ])("step aside for a message with %s", async (_name, overrides) => {
    expect(await findChatPages(options(overrides))).toBeUndefined()
    expect(getUsedPages).not.toHaveBeenCalled()
  })

  it("are not guessed from a receipt that never identified them", async () => {
    vi.mocked(getUsedPages).mockResolvedValue([
      { id: "7", title: "Krill", revision: "r" }
    ])
    expect(await findChatPages(options())).toBeUndefined()
  })

  it("are found again when the tab came back to an earlier one", async () => {
    vi.mocked(getUsedPages).mockResolvedValue([
      await used("7", "https://news.example/cod", "Cod"),
      await used("7")
    ])
    expect(await pagesFor()).toHaveLength(1)
  })

  it("are limited to the latest five", async () => {
    const ids = [11, 12, 13, 14, 15, 16]
    for (const id of ids) tabs[id] = { url: `${URL}/${id}`, title: "Krill" }
    vi.mocked(getUsedPages).mockResolvedValue(
      await Promise.all(ids.map((id) => used(String(id), `${URL}/${id}`)))
    )
    expect((await pagesFor()).map((page) => page.id)).toEqual(
      ids.slice(0, 5).map(String)
    )
  })
})

describe("reading a used page again", () => {
  it("drops the text when the user unticks the tab during the read", async () => {
    const { page } = await used("7")
    vi.mocked(requestPageContentWithRecovery).mockImplementation(async () => {
      vi.mocked(readStoppedPages).mockResolvedValue([page])
      return { success: true, title: "Krill", html: "text" }
    })
    expect(await pagesFor()).toEqual([])
  })

  it("drops the text when the tab moves on during the read", async () => {
    vi.mocked(requestPageContentWithRecovery).mockImplementation(async () => {
      tabs[7] = { url: "https://bank.example/", title: "Bank" }
      return { success: true, title: "Bank", html: "balance" }
    })
    expect(await pagesFor()).toEqual([])
  })

  it("drops text that came from another address", async () => {
    vi.mocked(requestPageContentWithRecovery).mockResolvedValue({
      success: true,
      html: "balance",
      extractionDebug: { url: "https://bank.example/" }
    } as never)
    expect(await pagesFor()).toEqual([])
  })

  it.each([
    ["fails", async () => Promise.reject(new Error("no receiver"))],
    ["is refused", async () => ({ success: false, html: "Access is off." })],
    ["is empty", async () => ({ success: true, html: "  " })]
  ])("adds nothing when the read %s", async (_name, answer) => {
    vi.mocked(requestPageContentWithRecovery).mockImplementation(
      answer as never
    )
    expect(await pagesFor()).toEqual([])
  })

  it("gives up on a page that never answers", async () => {
    const limit = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal)
    vi.mocked(requestPageContentWithRecovery).mockImplementation(
      () => new Promise(() => {})
    )
    const pages = pagesFor()
    await vi.waitFor(() =>
      expect(requestPageContentWithRecovery).toHaveBeenCalled()
    )
    limit.abort()
    expect(await pages).toEqual([])
    timeout.mockRestore()
  })

  it("stops with the turn", async () => {
    const turn = new AbortController()
    vi.mocked(requestPageContentWithRecovery).mockImplementation(
      () => new Promise(() => {})
    )
    const pages = pagesFor({ signal: turn.signal })
    await vi.waitFor(() =>
      expect(requestPageContentWithRecovery).toHaveBeenCalled()
    )
    turn.abort(new Error("stopped"))
    await expect(pages).rejects.toThrow("stopped")
  })
})

describe("sending a page after it was searched", () => {
  const pages = async () => [
    { id: "7", title: "Krill", content: "a", page: (await used("7")).page },
    {
      id: "8",
      title: "Cod",
      content: "b",
      page: (await used("8", "https://news.example/cod", "Cod")).page
    }
  ]

  it("leaves out only the page unticked meanwhile", async () => {
    const [krill, cod] = await pages()
    vi.mocked(readStoppedPages).mockResolvedValue([krill.page])
    expect(await pagesStillAllowed([krill, cod], "chat-1")).toEqual([cod])
  })

  it("leaves out every page once pages are off or the choices unreadable", async () => {
    vi.mocked(readStoppedPages).mockRejectedValueOnce(new Error("locked"))
    vi.mocked(readStoppedPages).mockRejectedValueOnce(new Error("locked"))
    expect(await pagesStillAllowed(await pages(), "chat-1")).toEqual([])
    vi.mocked(readChatContextSwitch).mockResolvedValue(false)
    expect(await pagesStillAllowed(await pages(), "chat-1")).toEqual([])
  })
})
