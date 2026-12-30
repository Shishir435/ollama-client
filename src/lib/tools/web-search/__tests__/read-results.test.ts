import { beforeEach, describe, expect, it, vi } from "vitest"

const { sendMessage, isExcludedUrl, rank } = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  isExcludedUrl: vi.fn(),
  rank: vi.fn()
}))
vi.mock("@/lib/browser-api", () => ({ browser: { runtime: { sendMessage } } }))
vi.mock("@/lib/persistence/client", () => ({
  ensurePersistenceHost: async () => {}
}))
vi.mock("@/contents/url-filter", () => ({ isExcludedUrl }))
vi.mock("@/lib/embeddings/native/client", () => ({
  rankWithBundledModel: rank
}))

import { PAGE_CHARS, readResults } from "../read-results"

const result = (url: string, snippet = "A short summary.") => ({
  title: "Title",
  url,
  snippet
})
const FILLER = "The harbour was quiet and the boats stayed in all day. ".repeat(
  20
)
const PAGE = `${FILLER}\n\nThe ringing station was founded in 1987 by Marta Oyelaran.\n\n${FILLER}`
const asked = () => sendMessage.mock.calls.map(([{ url }]) => url)

beforeEach(() => {
  vi.clearAllMocks()
  isExcludedUrl.mockResolvedValue(false)
  rank.mockImplementation(async (_, passages: string[]) =>
    passages.map((text) => (text.includes("Marta") ? 1 : 0))
  )
  sendMessage.mockResolvedValue({ ok: true, text: PAGE })
})

describe("readResults", () => {
  const query = "who founded the ringing station"

  it("gives the passages that answer, within the room for a page", async () => {
    const read = await readResults(query, [result("https://a.example/")], {
      open: true
    })
    const passages = read.get("https://a.example/") ?? []
    expect(passages.join("\n")).toContain("founded in 1987 by Marta Oyelaran")
    expect(passages.join("").length).toBeLessThanOrEqual(PAGE_CHARS)
  })

  it("never opens a local address or a site the user excluded", async () => {
    isExcludedUrl.mockImplementation(async (url) => url.includes("bank"))
    await readResults(
      query,
      [
        result("http://localhost:3000/"),
        result("http://192.168.1.1/"),
        result("https://bank.example/"),
        result("https://a.example/")
      ],
      { open: true }
    )
    expect(asked()).toEqual(["https://a.example/"])
  })

  it("leaves out pages that refuse or never mention the question", async () => {
    sendMessage.mockImplementation(async ({ url }) =>
      url.includes("refuses")
        ? { ok: false, error: "HTTP 403" }
        : { ok: true, text: "Please accept cookies to go on." }
    )
    const read = await readResults(
      query,
      [result("https://refuses.example/"), result("https://a.example/")],
      { open: true }
    )
    expect(read.size).toBe(0)
  })

  it("opens nothing when that is off, and still uses text it was sent", async () => {
    const read = await readResults(
      query,
      [result("https://a.example/"), result("https://b.example/", PAGE)],
      { open: false }
    )
    expect(sendMessage).not.toHaveBeenCalled()
    expect([...read.keys()]).toEqual(["https://b.example/"])
  })

  it("ranks by wording when the model fails", async () => {
    rank.mockRejectedValue(new Error("no worker"))
    const read = await readResults(query, [result("https://a.example/")], {
      open: true
    })
    expect(read.get("https://a.example/")?.join()).toContain("Marta")
  })

  it("stops when the user does", async () => {
    const stop = new AbortController()
    sendMessage.mockReturnValue(new Promise(() => {}))
    const reading = readResults(query, [result("https://a.example/")], {
      open: true,
      signal: stop.signal
    })
    stop.abort()
    await expect(reading).rejects.toThrow()
  })
})

it("takes the opening of a page and a table that matches along", async () => {
  rank.mockImplementation(async (_, passages: string[]) =>
    passages.map(() => 0)
  )
  const opening = `Node.js is a runtime. ${FILLER}`.slice(0, 500)
  const table = [
    "Release | Released | Latest",
    "26 (LTS) | 5 May 2026 | 26.15.1",
    "25 | 15 Oct 2025 | 25.9.0",
    "24 (LTS) | 6 May 2025 | 24.24.0"
  ].join("\n")
  const prose = "Each version gets a stable release that is supported. ".repeat(
    60
  )
  sendMessage.mockResolvedValue({
    ok: true,
    text: [opening, prose, table].join("\n\n")
  })
  const read = await readResults(
    "latest stable release version",
    [result("https://a.example/")],
    { open: true }
  )
  const text = read.get("https://a.example/")?.join("\n")
  expect(text).toContain("Node.js is a runtime.")
  expect(text).toContain("26.15.1")
})
