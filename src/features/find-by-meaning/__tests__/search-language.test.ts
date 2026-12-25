import { beforeEach, expect, it, vi } from "vitest"

const detectLanguage = vi.hoisted(() => vi.fn())
vi.mock("@/lib/browser-api", () => ({ browser: { i18n: { detectLanguage } } }))

import { wordsOnlyReason } from "../search-language"

const PAGE = "page text"
const detects = (byText: Record<string, string>, sure = true) =>
  detectLanguage.mockImplementation(async (text: string) => ({
    isReliable: text === PAGE ? sure : false,
    languages: byText[text] ? [{ language: byText[text], percentage: 100 }] : []
  }))
const reason = (query: string, lang = "en") =>
  wordsOnlyReason(query, lang, () => PAGE)

beforeEach(() => {
  detectLanguage.mockReset()
  detects({ [PAGE]: "en" })
})

it("uses meaning for an English page and search", async () => {
  expect(await reason("putting loaves in the fridge")).toBeUndefined()
})

it("goes by the words on a page in another language, whatever it claims", async () => {
  detects({ [PAGE]: "de" })
  expect(await reason("how does it rise", "en")).toBe("language")
})

it("believes the page about its language when its text is not clear", async () => {
  detects({ [PAGE]: "fr" }, false)
  expect(await reason("opening hours", "en-GB")).toBeUndefined()
  expect(await reason("opening hours", "de")).toBe("language")
})

it("goes by the words for a search the model cannot read", async () => {
  expect(await reason("क्या बच्चे खाता बना सकते हैं")).toBe("language")
  const german = "warum wird das Brot nicht gut"
  detects({ [PAGE]: "en", [german]: "de" })
  expect(await reason(german)).toBe("language")
})

it("does not let a guess about a short search turn meaning off", async () => {
  detects({ [PAGE]: "en", refund: "de", "vitamin deficiency symptoms": "es" })
  expect(await reason("refund")).toBeUndefined()
  expect(await reason("vitamin deficiency symptoms")).toBeUndefined()
})

it("falls back to the page's own statement when detection fails", async () => {
  detectLanguage.mockRejectedValue(new Error("unavailable"))
  expect(await reason("refund", "en")).toBeUndefined()
  expect(await reason("refund", "")).toBe("language")
})
