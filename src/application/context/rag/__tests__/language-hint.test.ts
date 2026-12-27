import { beforeEach, describe, expect, it, vi } from "vitest"
import { BUNDLED_MODEL } from "@/lib/embeddings/native/constants"
import { SETTINGS } from "@/lib/storage/settings"
import { noteLanguageApart } from "../language-hint"

const { detect, read, write } = vi.hoisted(() => ({
  detect: vi.fn(),
  read: vi.fn(),
  write: vi.fn()
}))
vi.mock("@/lib/browser-api", () => ({
  browser: { i18n: { detectLanguage: detect } }
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: read,
  writeSetting: write
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }))

const HINDI = "पैंथर्स ने कितने अंक दिए?"
const GERMAN = "Wie viele Punkte gab die Verteidigung ab?"
const PAGE = ["The Panthers defense gave up 308 points."]

/** The browser's answers: first for the question, then for the page. */
const speaks = (question: string, page: string, sure = true) => {
  detect
    .mockResolvedValueOnce({
      isReliable: false,
      languages: [{ language: question, percentage: 90 }]
    })
    .mockResolvedValueOnce({
      isReliable: sure,
      languages: [{ language: page, percentage: 90 }]
    })
}

beforeEach(() => {
  detect.mockReset()
  read.mockReset().mockResolvedValue(null)
  write.mockReset().mockResolvedValue(undefined)
})

describe("noteLanguageApart", () => {
  it.each([
    [HINDI, "hi"],
    [GERMAN, "de"]
  ])(
    "offers a multilingual model for %s about an English page",
    async (query, language) => {
      speaks(language, "en")
      await noteLanguageApart(query, PAGE, BUNDLED_MODEL)
      expect(write).toHaveBeenCalledExactlyOnceWith(
        SETTINGS.SEARCH_LANGUAGE_HINT,
        { language }
      )
    }
  )

  it("also offers it to someone whose server model reads only English", async () => {
    speaks("hi", "en")
    await noteLanguageApart(HINDI, PAGE, "nomic-embed-text:latest")
    expect(write).toHaveBeenCalledOnce()
  })

  it.each([
    ["the page is in the same language", GERMAN, "de", "de-AT", true],
    ["the page's language is unclear", HINDI, "hi", "en", false],
    [
      "the question is Hindi in Latin letters",
      "Panthers ne kitne points diye?",
      "hi-Latn",
      "en",
      true
    ],
    ["the browser cannot tell the question's language", HINDI, "", "en", true]
  ])("stays quiet when %s", async (_name, query, asked, page, sure) => {
    speaks(asked, page, sure)
    await noteLanguageApart(query, PAGE, BUNDLED_MODEL)
    expect(write).not.toHaveBeenCalled()
  })

  it("offers it between two languages that both use other letters", async () => {
    speaks("hi", "zh")
    await noteLanguageApart(HINDI, ["黑豹队的防守只丢了308分。"], BUNDLED_MODEL)
    expect(write).toHaveBeenCalledOnce()
  })

  it("keeps an answer given while it was still looking", async () => {
    read.mockResolvedValueOnce(null).mockResolvedValueOnce({ language: null })
    speaks("hi", "en")
    await noteLanguageApart(HINDI, PAGE, BUNDLED_MODEL)
    expect(write).not.toHaveBeenCalled()
  })

  it("does not mistake a neighbouring language for a gap", async () => {
    speaks("mr", "hi")
    await noteLanguageApart(HINDI, [HINDI], BUNDLED_MODEL)
    expect(write).not.toHaveBeenCalled()
  })

  it.each([
    [
      "the question is in English",
      "How many points did they give up?",
      BUNDLED_MODEL
    ],
    ["the model reads many languages", HINDI, "embeddinggemma:latest"],
    ["the question is too short to tell", "Panthers Punkte?", BUNDLED_MODEL]
  ])("does not even ask the browser when %s", async (_name, query, model) => {
    await noteLanguageApart(query, PAGE, model)
    expect(detect).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it.each([[{ language: "hi" }], [{ language: null }]])(
    "never offers it twice (%o)",
    async (stored) => {
      read.mockResolvedValue(stored)
      speaks("hi", "en")
      await noteLanguageApart(HINDI, PAGE, BUNDLED_MODEL)
      expect(write).not.toHaveBeenCalled()
    }
  )

  it("never fails the search it belongs to", async () => {
    read.mockRejectedValue(new Error("storage is gone"))
    await expect(
      noteLanguageApart(HINDI, PAGE, BUNDLED_MODEL)
    ).resolves.toBeUndefined()
  })
})
