import { describe, expect, it } from "vitest"
import { pageUrlForSelectionAction } from "../page-url"
import {
  languageDisplayName,
  resolveTranslationTarget
} from "../translation-language"

describe("resolveTranslationTarget", () => {
  it.each([
    ["ja", "fr-FR", "ja", "Japanese"],
    ["de-AT", undefined, "de", "German"],
    [undefined, "es-MX", "es", "Spanish"],
    ["auto", "it", "it", "Italian"],
    ["system", "ru-RU", "ru", "Russian"],
    [undefined, undefined, "en", "English"],
    ["", "", "en", "English"]
  ])("stored %s with browser %s targets %s", (stored, browser, code, name) => {
    expect(resolveTranslationTarget(stored, browser)).toEqual({ code, name })
  })
})

describe("languageDisplayName", () => {
  it("names a language in another language", () => {
    expect(languageDisplayName("ja", "fr")).toBe("japonais")
  })
})

describe("pageUrlForSelectionAction", () => {
  it.each([
    ["https://a.test/x/y?q=1#h", "https://a.test/x/y"],
    ["http://a.test:8080/", "http://a.test:8080/"],
    ["chrome://settings", ""],
    ["not a url", ""]
  ])("reduces %s to %s", (input, expected) => {
    expect(pageUrlForSelectionAction(input)).toBe(expected)
  })
})
