import { beforeEach, describe, expect, it, vi } from "vitest"
import type {
  PageMessage,
  PageReading,
  PaintRequest,
  AccessReply
} from "../page-script"

const mocks = vi.hoisted(() => ({
  executeScript: vi.fn(),
  insertCSS: vi.fn(async () => undefined),
  connect: vi.fn(),
  getTab: vi.fn(),
  isFirefox: vi.fn(() => false),
  access: vi.fn(),
  tabAccess: true,
  embed: vi.fn(),
  wordsOnly: vi.fn(),
  rpc: vi.fn(),
  updateTab: vi.fn(async () => undefined),
  readPdf: vi.fn(),
  requestPage: vi.fn(),
  seek: vi.fn(async () => undefined)
}))
vi.mock("@/lib/pdf-tab/pdf-tab-client", () => ({ readPdfTab: mocks.readPdf }))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  requestPageContentWithRecovery: mocks.requestPage
}))
vi.mock("@/features/chat/lib/seek-video", () => ({ seekInTab: mocks.seek }))
vi.mock("@/lib/browser-api", () => ({
  browser: {
    scripting: {
      executeScript: mocks.executeScript,
      insertCSS: mocks.insertCSS
    },
    tabs: { connect: mocks.connect, get: mocks.getTab, update: mocks.updateTab }
  },
  isFirefox: mocks.isFirefox
}))
vi.mock("@/lib/browser-tab-access", () => ({
  classifyTabAccess: mocks.access
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: async () => mocks.tabAccess
}))
vi.mock("@/lib/storage/content-policy-settings", () => ({
  TAB_ACCESS_SETTING: {}
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), debug: vi.fn() } }))
vi.mock("@/lib/embeddings/native/client", () => ({
  loadBundledWorkers: async () => 0,
  generateBundledEmbedding: mocks.embed
}))
vi.mock("@/protocol/extension-client", () => ({
  extensionRpcClient: { call: mocks.rpc }
}))
vi.mock("../search-language", () => ({ wordsOnlyReason: mocks.wordsOnly }))

import { type FindProgress, FindSession } from "../find-session"
import { describeFrame } from "../page-script"
import { passageMemory } from "../passage-memory"

const PAGE = "https://site.example/article"
const PDF = `${PAGE}/a.pdf`
const TEXTS = [
  "Bakers refrigerate the shaped dough until morning.",
  "Wash the bowl by hand."
]
const reading = (texts = TEXTS, version = 1): PageReading => ({
  type: "reading",
  version,
  lang: "en",
  passages: texts.map((text, id) => ({
    id,
    text,
    heading: "",
    minor: false,
    away: id
  }))
})

const makePort = (frameId: number) => {
  const messages = new Set<(value: PageMessage) => void>()
  const closes = new Set<() => void>()
  return {
    frameId,
    sent: [] as PaintRequest[],
    allowed: [] as string[],
    postMessage(request: PaintRequest | AccessReply) {
      if (request.type === "paint") this.sent.push(request)
      else if (request.allowed) {
        this.allowed.push(request.url)
        this.answer(reading())
      }
    },
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener: (value: PageMessage) => void) =>
        messages.add(listener)
    },
    onDisconnect: {
      addListener: (listener: () => void) => closes.add(listener)
    },
    answer: (value: PageMessage) => {
      for (const listener of messages) listener(value)
    },
    drop: () => {
      for (const listener of closes) listener()
    }
  }
}

let ports: Map<number, ReturnType<typeof makePort>>
let frames: { frameId: number; result: { url: string; type?: string } }[]
/** Where a frame is by the time it is connected, if it moved on meanwhile. */
let arrivals: Map<number, string>
const addressOf = (id: number) =>
  frames.find(({ frameId }) => frameId === id)?.result.url
let progress: FindProgress[]
const events = {
  onProgress: (value: FindProgress) => progress.push(value),
  onPageChange: vi.fn(),
  onLost: vi.fn()
}

beforeEach(() => {
  vi.clearAllMocks()
  passageMemory.clear()
  ports = new Map()
  arrivals = new Map()
  progress = []
  frames = [{ frameId: 0, result: { url: PAGE, type: "text/html" } }]
  mocks.tabAccess = true
  mocks.isFirefox.mockReturnValue(false)
  mocks.getTab.mockResolvedValue({ url: PAGE, incognito: false })
  mocks.access.mockImplementation(async (url?: string) =>
    !url?.startsWith("https:")
      ? "restricted"
      : url.includes("bank")
        ? "excluded"
        : "ok"
  )
  mocks.executeScript.mockImplementation(
    async ({ func }: { func?: unknown }) => (func ? frames : [])
  )
  mocks.connect.mockImplementation(
    (_tab: number, { frameId }: { frameId: number }) => {
      const port = makePort(frameId)
      ports.set(frameId, port)
      const url = arrivals.get(frameId) ?? addressOf(frameId) ?? ""
      queueMicrotask(() => port.answer({ type: "address", url }))
      return port
    }
  )
  mocks.wordsOnly.mockResolvedValue(undefined)
  /** No multilingual search model, unless a test sets one up. */
  mocks.rpc.mockReset().mockResolvedValue({ ok: false })
  mocks.embed.mockImplementation(async (text: string) =>
    /dough|fridge/.test(text) ? [1, 0] : [0, 1]
  )
})

const open = async () => {
  const session = await FindSession.open(7, events)
  if (typeof session === "string") throw new Error(session)
  return session
}

const settle = () => new Promise((done) => setTimeout(done, 20))

describe("the address a frame answers with", () => {
  const top = { location: { href: PAGE } } as Record<string, unknown>
  top.parent = top
  const frame = (href: string, parent: unknown) => ({
    location: { href },
    parent
  })
  const describeIn = (view: unknown) => {
    vi.stubGlobal("window", view)
    /** A frame's content can name any base address it likes. */
    vi.stubGlobal("document", {
      baseURI: "https://allowed.example/",
      contentType: "text/html"
    })
    try {
      return describeFrame().url
    } finally {
      vi.unstubAllGlobals()
    }
  }

  it("is its own, or that of the page that wrote it", () => {
    const bank = frame("https://bank.example/", top)
    expect(describeIn(bank)).toBe("https://bank.example/")
    expect(describeIn(frame("about:srcdoc", bank))).toBe(
      "https://bank.example/"
    )
    expect(describeIn(frame("about:blank", frame("about:srcdoc", top)))).toBe(
      PAGE
    )
    expect(describeIn(frame("data:text/html,x", top))).toBe("data:text/html,x")
  })

  it("is missing when the frame may not see its parent", () => {
    const foreign = {
      get location() {
        throw new DOMException("Blocked", "SecurityError")
      }
    }
    expect(describeIn(frame("about:srcdoc", foreign))).toBeUndefined()
  })
})

describe("coming back to a page", () => {
  it("does not read again what it has read before", async () => {
    const first = await open()
    await first.search("dough")
    expect(mocks.embed).toHaveBeenCalledTimes(1 + TEXTS.length)
    first.close()

    mocks.embed.mockClear()
    const second = await open()
    await second.search("fridge")
    expect(mocks.embed.mock.calls.map(([text]) => text)).toEqual(["fridge"])
    expect(progress.at(-1)).toMatchObject({
      read: TEXTS.length,
      total: TEXTS.length,
      done: true
    })
  })
})

describe("a search the bundled model does not understand", () => {
  const route = "ollama:embeddinggemma:300m:localhost"
  beforeEach(() => {
    mocks.wordsOnly.mockResolvedValue("language")
    mocks.rpc.mockImplementation(
      async (_method: string, { texts }: { texts: string[] }) => ({
        ok: true,
        route,
        /** Not of length one, as some servers send them. */
        embeddings: texts.map((text) =>
          /Teig|dough/.test(text) ? [5, 0] : [0, 5]
        )
      })
    )
  })

  it("is read by the user's own multilingual model", async () => {
    const session = await open()
    await session.search("Teig")
    const last = progress.at(-1)
    expect(last?.wordsOnly).toBeUndefined()
    expect(last?.matches.map(({ item }) => item.text)).toEqual([TEXTS[0]])
    expect(last?.matches[0].similarity).toBeCloseTo(1)
    expect(mocks.embed).not.toHaveBeenCalled()
  })

  it("never compares the vectors of two models", async () => {
    const session = await open()
    await session.search("Teig")
    mocks.wordsOnly.mockResolvedValue(undefined)
    await session.search("dough")
    expect(mocks.embed).toHaveBeenCalledTimes(1 + TEXTS.length)
    /** Nor reads anything twice for either. */
    mocks.rpc.mockClear()
    mocks.wordsOnly.mockResolvedValue("language")
    await session.search("Teig")
    expect(mocks.rpc).toHaveBeenCalledOnce()
  })

  it("reads the page again when the same model answers from another server", async () => {
    const session = await open()
    await session.search("Teig")
    mocks.rpc.mockClear()
    mocks.rpc.mockImplementation(async (_method, { texts }) => ({
      ok: true,
      route: "ollama:embeddinggemma:300m:127.0.0.1:8080",
      embeddings: texts.map(() => [0, 5, 1])
    }))
    await session.search("Teig")
    const asked = mocks.rpc.mock.calls.flatMap(([, { texts }]) => texts)
    expect(asked).toEqual(expect.arrayContaining(["Teig", ...TEXTS]))
  })

  it.each([
    ["there is no such model", async () => ({ ok: false })],
    [
      "it cannot be reached",
      async () => {
        throw new Error("offline")
      }
    ]
  ])("falls back to the words when %s", async (_why, reply) => {
    mocks.rpc.mockImplementation(reply)
    const session = await open()
    await session.search("bowl")
    expect(progress.at(-1)).toMatchObject({ done: true, wordsOnly: "language" })
    expect(progress.at(-1)?.matches.map(({ item }) => item.text)).toEqual([
      TEXTS[1]
    ])
  })
})

describe("opening a page", () => {
  it.each([
    ["off", () => (mocks.tabAccess = false)],
    [
      "private",
      () => mocks.getTab.mockResolvedValue({ url: PAGE, incognito: true })
    ],
    ["excluded", () => mocks.getTab.mockResolvedValue({ url: `${PAGE}/bank` })],
    [
      "restricted",
      () => mocks.getTab.mockResolvedValue({ url: "chrome://version" })
    ]
  ])("refuses a page that is %s before touching it", async (why, arrange) => {
    arrange()
    expect(await FindSession.open(7, events)).toBe(why)
    expect(mocks.executeScript).not.toHaveBeenCalled()
    expect(mocks.insertCSS).not.toHaveBeenCalled()
  })

  describe("a PDF", () => {
    beforeEach(() => {
      mocks.readPdf.mockResolvedValue({
        ok: true,
        pages: [
          { pageNumber: 1, text: TEXTS[1] },
          { pageNumber: 4, text: TEXTS[0] }
        ]
      })
    })

    it.each([
      [
        "by its address when no script may run in it",
        () => {
          mocks.getTab.mockResolvedValue({ url: PDF })
          mocks.executeScript.mockRejectedValue(new Error("Cannot access"))
        }
      ],
      [
        "without a telling address",
        () => {
          frames[0].result.type = "application/pdf"
        }
      ]
    ])("is recognized %s and searched by page", async (_how, arrange) => {
      arrange()
      const session = await open()
      expect(mocks.connect).not.toHaveBeenCalled()
      expect(session.alive).toBe(true)
      await session.search("dough")
      const [match] = progress.at(-1)?.matches ?? []
      expect(match.item).toMatchObject({ text: TEXTS[0], place: { page: 4 } })
      expect(mocks.requestPage).not.toHaveBeenCalled()
    })

    const goToMatch = async () => {
      mocks.getTab.mockResolvedValue({ url: `${PDF}#page=2` })
      frames[0].result.type = "application/pdf"
      const session = await open()
      await session.search("dough")
      session.goTo((progress.at(-1) as FindProgress).matches[0].item)
    }

    it("is loaded again at the page of a match", async () => {
      await goToMatch()
      await vi.waitFor(() =>
        expect(mocks.executeScript).toHaveBeenLastCalledWith(
          expect.objectContaining({
            target: { tabId: 7 },
            args: [`${PDF}#page=4`]
          })
        )
      )
      expect(mocks.updateTab).not.toHaveBeenCalled()
    })

    it("is turned by its address in a viewer that lets no script in", async () => {
      mocks.executeScript.mockRejectedValue(new Error("Cannot access"))
      await goToMatch()
      await vi.waitFor(() =>
        expect(mocks.updateTab).toHaveBeenCalledWith(7, {
          url: `${PDF}#page=4`
        })
      )
    })

    it("is not taken for one by its address alone", async () => {
      mocks.getTab.mockResolvedValue({ url: PDF })
      const session = await open()
      await session.search("dough")
      expect(mocks.readPdf).not.toHaveBeenCalled()
      expect(progress.at(-1)?.matches[0].item.text).toBe(TEXTS[0])
    })

    it("tells where reading a very long one stopped", async () => {
      frames[0].result.type = "application/pdf"
      const cutAt = { page: 4, pages: 900 }
      mocks.readPdf.mockResolvedValue({
        ok: true,
        pages: [{ pageNumber: 4, text: TEXTS[0] }],
        cutAt
      })
      expect((await open()).cutAt).toEqual(cutAt)
    })

    describe("in Firefox, at an address that does not tell", () => {
      beforeEach(() => {
        mocks.isFirefox.mockReturnValue(true)
        mocks.executeScript.mockRejectedValue(new Error("Cannot access"))
      })

      it("is recognized by the file itself", async () => {
        const session = await open()
        await session.search("dough")
        expect(progress.at(-1)?.matches[0].item.place).toEqual({ page: 4 })
      })

      it.each([
        ["pdf_password", "pdf_password"],
        ["pdf_corrupt", "restricted"]
      ])("answers %s with %s", async (issue, why) => {
        mocks.readPdf.mockResolvedValue({ ok: false, issue })
        expect(await FindSession.open(7, events)).toBe(why)
      })
    })

    it("says why it cannot be read", async () => {
      frames[0].result.type = "application/pdf"
      mocks.readPdf.mockResolvedValue({ ok: false, issue: "pdf_no_text" })
      expect(await FindSession.open(7, events)).toBe("pdf_no_text")
    })
  })

  describe("a video page", () => {
    beforeEach(() => {
      const url = "https://www.youtube.com/watch?v=abc"
      frames[0].result.url = url
      mocks.getTab.mockResolvedValue({ url })
      mocks.requestPage.mockResolvedValue({
        transcript: `[1:05] ${TEXTS[0]}`
      })
    })

    it("reads what is said once something is searched, and plays it from there", async () => {
      const session = await open()
      expect(mocks.requestPage).not.toHaveBeenCalled()
      await session.search("dough")
      await vi.waitFor(() =>
        expect(
          progress.at(-1)?.matches.map(({ item }) => item.place)
        ).toContainEqual({ seconds: 65 })
      )
      await session.search("fridge")
      expect(mocks.requestPage).toHaveBeenCalledOnce()
      const spoken = progress
        .at(-1)
        ?.matches.find(({ item }) => item.place) as FindProgress["matches"][0]
      session.goTo(spoken.item)
      expect(mocks.seek).toHaveBeenCalledWith(7, expect.any(String), 65)
    })

    it("still searches the page when the captions cannot be read", async () => {
      mocks.requestPage.mockRejectedValue(new Error("no captions"))
      const session = await open()
      await session.search("dough")
      expect(progress.at(-1)?.matches[0].item.text).toBe(TEXTS[0])
    })
  })

  it("refuses a page that moved somewhere excluded meanwhile", async () => {
    frames[0].result.url = "https://bank.example/"
    expect(await FindSession.open(7, events)).toBe("excluded")
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  it("never reads an embedded frame of an excluded site", async () => {
    frames.push(
      { frameId: 4, result: { url: "https://bank.example/widget" } },
      { frameId: 5, result: { url: "https://video.example/embed" } },
      { frameId: 6, result: { url: "data:text/html,x" } }
    )
    await open()
    expect([...ports.keys()]).toEqual([0, 5])
    expect(mocks.insertCSS).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId: 7, frameIds: [0, 5] } })
    )
  })

  it("reads nothing from a frame that moved after its address was checked", async () => {
    frames.push({ frameId: 5, result: { url: "https://video.example/embed" } })
    arrivals.set(5, "https://bank.example/")
    await open()
    await settle()
    expect(ports.get(0)?.allowed).toEqual([PAGE])
    expect(ports.get(5)?.allowed).toEqual([])
  })

  it("reads nothing from a page that moved after its address was checked", async () => {
    arrivals.set(0, "https://bank.example/")
    expect(await FindSession.open(7, events)).toBe("failed")
    expect(ports.get(0)?.allowed).toEqual([])
  })

  it("drops a frame at an excluded address, and takes it back at an allowed one", async () => {
    frames.push({ frameId: 5, result: { url: "https://video.example/embed" } })
    const session = await open()
    await settle()
    await session.search("fridge")
    const inFrame = () =>
      progress.at(-1)?.matches.some(({ item }) => item.frameId === 5)
    expect(inFrame()).toBe(true)
    ports.get(5)?.answer({ type: "address", url: "https://bank.example/" })
    await vi.waitFor(() => expect(inFrame()).toBe(false))
    expect(session.alive).toBe(true)
    ports.get(5)?.answer({ type: "address", url: "https://video.example/next" })
    await vi.waitFor(() => expect(inFrame()).toBe(true))
  })

  it("adds a frame that loads later, unless its site is excluded", async () => {
    await open()
    frames.push(
      { frameId: 4, result: { url: "https://bank.example/widget" } },
      { frameId: 5, result: { url: "https://video.example/embed" } }
    )
    ports.get(0)?.answer({ type: "frames" })
    await vi.waitFor(() => expect([...ports.keys()]).toEqual([0, 5]))
    expect(mocks.insertCSS).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { tabId: 7, frameIds: [5] } })
    )

    /** The frame moves on: first to an excluded page, then to an allowed one. */
    const first = ports.get(5)
    first?.drop()
    frames[2].result.url = "https://bank.example/"
    ports.get(0)?.answer({ type: "frames" })
    await settle()
    expect(ports.get(5)).toBe(first)
    frames[2].result.url = "https://video.example/next"
    ports.get(0)?.answer({ type: "frames" })
    await vi.waitFor(() => expect(ports.get(5)).not.toBe(first))
    expect(mocks.connect).toHaveBeenCalledTimes(3)
  })

  it("adds no frame once it is closed", async () => {
    const session = await open()
    frames.push({ frameId: 5, result: { url: "https://video.example/embed" } })
    ports.get(0)?.answer({ type: "frames" })
    session.close()
    await settle()
    expect([...ports.keys()]).toEqual([0])
  })

  it("still opens the page when a frame disappears", async () => {
    frames.push({ frameId: 5, result: { url: "https://video.example/embed" } })
    mocks.insertCSS
      .mockRejectedValueOnce(new Error("No frame with id 5"))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("No frame with id 5"))
    await open()
    await settle()
    expect([...ports.keys()]).toEqual([0])
  })

  it("says so when the browser blocks the page", async () => {
    mocks.executeScript.mockRejectedValue(new Error("Cannot access contents"))
    expect(await FindSession.open(7, events)).toBe("restricted")
  })

  it("paints from the origin each browser honours", async () => {
    await open()
    expect(mocks.insertCSS).toHaveBeenLastCalledWith(
      expect.objectContaining({ origin: "AUTHOR" })
    )
    mocks.isFirefox.mockReturnValue(true)
    await open()
    expect(mocks.insertCSS).toHaveBeenLastCalledWith(
      expect.objectContaining({ origin: "USER" })
    )
  })
})

describe("searching", () => {
  it("shows the passage that means the same, and reads each one once", async () => {
    const session = await open()
    await session.search("putting it in the fridge")
    expect(progress.at(-1)).toMatchObject({ done: true, read: 2, total: 2 })
    expect(progress.at(-1)?.matches.map(({ item }) => item.id)).toEqual([0])
    mocks.embed.mockClear()
    await session.search("the fridge again")
    expect(mocks.embed).toHaveBeenCalledTimes(1)
  })

  it("leaves the model alone when only words can help", async () => {
    mocks.wordsOnly.mockResolvedValue("language")
    const session = await open()
    await session.search("bowl")
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(progress.at(-1)).toMatchObject({ done: true, wordsOnly: "language" })
    expect(progress.at(-1)?.matches.map(({ item }) => item.id)).toEqual([1])
  })

  it("keeps the matching words when the model cannot run", async () => {
    mocks.embed.mockRejectedValue(new Error("no wasm"))
    const session = await open()
    await session.search("bowl")
    expect(progress.at(-1)).toMatchObject({ done: true, wordsOnly: "model" })
    expect(progress.at(-1)?.matches).toHaveLength(1)
  })

  it("goes back to words alone when the model stops halfway", async () => {
    mocks.embed.mockImplementation(async (text: string) => {
      if (text === TEXTS[1]) throw new Error("out of memory")
      return [1, 0]
    })
    const session = await open()
    await session.search("bowl fridge")
    expect(progress.at(-1)).toMatchObject({ done: true, wordsOnly: "model" })
    expect(progress.at(-1)?.matches).toMatchObject([
      { item: { id: 1 }, worded: true }
    ])
    expect(progress.at(-1)?.matches[0].similarity).toBeUndefined()
  })

  it("stops the last search when a new one starts", async () => {
    const session = await open()
    const first = session.search("fridge")
    const second = session.search("")
    await Promise.all([first, second])
    expect(progress).toEqual([])
  })

  it("searches again when the page changes", async () => {
    const session = await open()
    await session.search("fridge")
    ports.get(0)?.answer(reading(["Cold dough keeps for a day."], 2))
    expect(events.onPageChange).toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(progress.at(-1)).toMatchObject({
        done: true,
        total: 1,
        matches: [{ item: { text: "Cold dough keeps for a day." } }]
      })
    )
  })

  it("tells of text that arrives before anything is searched", async () => {
    const session = await open()
    ports.get(0)?.answer(reading([], 2))
    expect(session.hasText).toBe(false)
    events.onPageChange.mockClear()
    ports.get(0)?.answer(reading(TEXTS, 3))
    expect(events.onPageChange).toHaveBeenCalledTimes(1)
    expect(session.hasText).toBe(true)
    expect(progress).toEqual([])
  })

  it("lists the page's matches before those of a frame that was read first", async () => {
    frames.unshift({
      frameId: 5,
      result: { url: "https://video.example/embed" }
    })
    const session = await open()
    await session.search("dough")
    const from = progress.at(-1)?.matches.map(({ item }) => item.frameId) ?? []
    expect(new Set(from)).toEqual(new Set([0, 5]))
    expect(from).toEqual([...from].sort((a, b) => a - b))
  })

  it("asks each frame to paint only its own matches", async () => {
    frames.push({ frameId: 5, result: { url: "https://video.example/embed" } })
    const session = await open()
    await session.search("fridge")
    const matches = progress.at(-1)?.matches ?? []
    expect(matches.map(({ item }) => item.frameId).sort()).toEqual([0, 5])
    const inFrame = matches.find(({ item }) => item.frameId === 5)
    session.paint(matches, inFrame, "asked")
    expect(ports.get(0)?.sent.at(-1)).toMatchObject({ ids: [0], version: 1 })
    expect(ports.get(0)?.sent.at(-1)).not.toHaveProperty("current")
    expect(ports.get(5)?.sent.at(-1)).toMatchObject({
      ids: [0],
      current: 0,
      reveal: "asked"
    })
  })

  it("ends when the page is left", async () => {
    const session = await open()
    ports.get(0)?.drop()
    expect(events.onLost).toHaveBeenCalledTimes(1)
    expect(session.alive).toBe(false)
  })
})
