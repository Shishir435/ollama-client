import { describe, expect, it } from "vitest"
import de from "@/locales/de/translation.json"
import en from "@/locales/en/translation.json"
import es from "@/locales/es/translation.json"
import fr from "@/locales/fr/translation.json"
import hi from "@/locales/hi/translation.json"
import it_ from "@/locales/it/translation.json"
import ja from "@/locales/ja/translation.json"
import ru from "@/locales/ru/translation.json"
import zh from "@/locales/zh/translation.json"
import { longPageLength } from "../page-length"
import { requestLanguage } from "../request-language"
import { asksForCurrentPage, pageSummaryStyle } from "../summary-request"

describe("page summary requests", () => {
  it.each([de, en, es, fr, hi, it_, ja, ru, zh])(
    "knows the app's own prompt in every language",
    (locale) => {
      const prompt = locale.welcome.prompts.summarize.text
      expect(pageSummaryStyle(prompt, true)).toBe("outline")
      expect(asksForCurrentPage(prompt, false)).toBe(true)
    }
  )

  it.each([
    "",
    "Summarize",
    "tl;dr",
    "Summarise this video",
    "can you summarize this 30 minute video please",
    "give me a summary of this article",
    "what are the key points of this video?",
    "What is this video about?",
    "summarize this video in hindi",
    "is video ka summary do",
    "इस वीडियो का सारांश दो",
    "总结一下这个视频"
  ])("reads the whole page for %j", (request) => {
    expect(pageSummaryStyle(request, true)).toBe("outline")
  })

  it.each([
    "summarize in 3 bullet points",
    "summarize this article in one sentence",
    "summarize this for a 5 year old",
    "Summarize this page and list action items",
    "この動画を3行で要約して"
  ])("follows the form %j asks for", (request) => {
    expect(pageSummaryStyle(request, true)).toBe("directed")
  })

  it.each([
    "Summarize the pricing",
    "summarize the part about funding",
    "summarize the first 10 minutes",
    "summarize our conversation",
    "summarize your last answer",
    "summarize the comments",
    "write a summary email to my boss",
    "what does he say about training?",
    "Give me an overview of React hooks",
    `Summarize this: ${"pasted text ".repeat(40)}`
  ])("leaves %j to the passage search", (request) => {
    expect(pageSummaryStyle(request, true)).toBeUndefined()
  })

  it("reads the current page only when the message points at it", () => {
    expect(asksForCurrentPage("Summarize", true)).toBe(true)
    expect(asksForCurrentPage("Summarize", false)).toBe(false)
    expect(asksForCurrentPage("", true)).toBe(false)
    expect(asksForCurrentPage("summarize this video", false)).toBe(true)
    expect(asksForCurrentPage("what is on this page?", true)).toBe(false)
  })
})

describe("the language of a summary", () => {
  it.each([
    ["Summarize this video", "English"],
    ["summarize this in hindi", "Hindi"],
    ["is video ka summary hindi me do", "Hindi"],
    ["is video ka summary do", "Hinglish"],
    ["Fasse diese Seite zusammen.", "German"],
    ["Resume esta página.", "Spanish"],
    ["Résume cette page.", "French"],
    ["Riassumi questa pagina.", "Italian"],
    ["このページを要約してください。", "Japanese"],
    ["请总结这个页面。", "Chinese"],
    ["Кратко перескажи эту страницу.", "Russian"]
  ])("%j is answered in %s", (request, language) => {
    expect(requestLanguage(request)).toMatch(new RegExp(`^${language}`))
  })

  it("does not guess when nothing says", () => {
    expect(requestLanguage("")).toBeUndefined()
    expect(requestLanguage("이 페이지 요약 ç")).toBe("Korean")
    expect(requestLanguage("podsumuj tę stronę")).toBeUndefined()
  })
})

describe("page length", () => {
  it("is told only for a long page, in minutes for a video", () => {
    expect(longPageLength("Short page.")).toBeUndefined()
    expect(longPageLength("word ".repeat(6000))).toEqual({ words: 6001 })
    const video = Array.from(
      { length: 600 },
      (_, i) =>
        `${Math.floor(i / 10)}:${String((i % 10) * 6).padStart(2, "0")} some spoken words in a caption line`
    ).join("\n")
    expect(longPageLength(video)?.minutes).toBe(60)
  })
})
