import { describe, expect, it } from "vitest"
import { DEFAULT_EXCLUDE_URLS } from "@/lib/constants"
import {
  isRegexUrlPattern,
  matchesExclusionPattern,
  validateExclusionPattern
} from "../url-exclusion-pattern"

describe("matchesExclusionPattern", () => {
  it.each([
    ["https://bank.com/login", "bank.com", true],
    ["https://www.bank.com/", "bank.com", true],
    ["https://secure.accounts.bank.com/x", "bank.com", true],
    ["https://BANK.com/", "Bank.COM", true],
    ["https://notbank.com/", "bank.com", true],
    ["https://bank.com.evil.org/", "bank.com", true],
    ["https://example.org/?next=bank.com", "bank.com", true],
    ["https://bank.com/", "https://bank.com", true],
    ["http://localhost:3000/app", "localhost:3000", true],
    ["http://localhost:4000/app", "localhost:3000", false],
    ["http://192.168.1.5/admin", "192.168.1.5", true]
  ])("plain domain: %s vs %s -> %s", (url, pattern, expected) => {
    /**
     * The last three `true` rows over-match on purpose: a plain pattern still
     * matches anywhere, as it did before domains were understood, so no
     * stored exclusion ever starts letting a page through.
     */
    expect(matchesExclusionPattern(url, pattern)).toBe(expected)
  })

  it.each([
    ["https://a.example.com/", "*.example.com", true],
    ["https://a.b.example.com/", "*.example.com", true],
    ["https://example.com/", "*.example.com", true],
    ["https://example.org/", "*.example.com", false],
    ["https://myexample.com/", "*.example.com", false],
    ["https://example.com/private/a", "example.com/private/*", true],
    ["https://example.com/private", "example.com/private/*", true],
    ["https://example.com/public/a", "example.com/private/*", false],
    ["https://www.example.com/private/a?x=1", "example.com/private/*", true],
    ["https://example.com/private-notes", "example.com/private", true],
    ["https://example.com/a/private/b", "example.com/private/*", false],
    ["https://shop.example.com/cart", "shop.*.com", true],
    ["https://example.com/anything", "example.com/*", true]
  ])("wildcard: %s vs %s -> %s", (url, pattern, expected) => {
    expect(matchesExclusionPattern(url, pattern)).toBe(expected)
  })

  it.each(["/login", "192.168.", "bank.co"])(
    "still excludes what the old match-anywhere reading of %s did",
    (pattern) => {
      expect(
        matchesExclusionPattern(
          "https://www.bank.com/login?from=192.168.1.5",
          pattern
        )
      ).toBe(true)
    }
  )

  it("matches a bare word anywhere, as plain entries always did", () => {
    expect(matchesExclusionPattern("https://x.test/admin/panel", "admin")).toBe(
      true
    )
    expect(matchesExclusionPattern("https://x.test/home", "admin")).toBe(false)
  })

  it.each([
    ["https://login.example.com/", "^https://login\\.", true],
    ["https://other.example.com/", "^https://login\\.", false],
    ["https://x.foo.bar", "foo\\.bar", true],
    ["https://a.private.b/", ".*\\.private\\..*", true],
    ["about:blank", "^about:.*", true],
    ["https://example.com/admin[panel", "admin[", true],
    ["https://example.com/admin", "admin[", false]
  ])("regex compat: %s vs %s -> %s", (url, pattern, expected) => {
    expect(matchesExclusionPattern(url, pattern)).toBe(expected)
  })

  it("keeps every shipped default pattern working as a regex", () => {
    for (const pattern of DEFAULT_EXCLUDE_URLS) {
      expect(isRegexUrlPattern(pattern), pattern).toBe(true)
    }
    expect(
      matchesExclusionPattern("chrome://settings", DEFAULT_EXCLUDE_URLS[0])
    ).toBe(true)
    expect(
      matchesExclusionPattern("https://example.com", DEFAULT_EXCLUDE_URLS[0])
    ).toBe(false)
  })

  it("never throws on unusable input and refuses runaway wildcards", () => {
    expect(matchesExclusionPattern("not a url", "example.com")).toBe(false)
    expect(matchesExclusionPattern("not a url", "not")).toBe(true)
    expect(matchesExclusionPattern("https://example.com/", "")).toBe(false)
    expect(matchesExclusionPattern("https://example.com/", "   ")).toBe(false)
    expect(
      matchesExclusionPattern("https://example.org/a", "e*x*a*m*p*l*e*.com")
    ).toBe(false)
  })
})

describe("validateExclusionPattern", () => {
  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["*", "too_broad"],
    ["https://*", "too_broad"],
    ["two words", "invalid"],
    ["^https://(unclosed", "invalid"],
    ["bank.com", null],
    ["*.example.com", null],
    ["example.com/private/*", null],
    ["^https://example\\.com/private.*", null]
  ])("%j -> %s", (pattern, expected) => {
    expect(validateExclusionPattern(pattern)).toBe(expected)
  })
})
