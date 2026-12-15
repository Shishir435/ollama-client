import { describe, expect, it } from "vitest"
import {
  compileSafePattern,
  matchesUserPattern,
  profilePatternMatchesUrl
} from "@/lib/url-pattern"

describe("compileSafePattern", () => {
  it("compiles ordinary URL patterns", () => {
    expect(compileSafePattern("^https://login\\.")).toBeInstanceOf(RegExp)
    expect(compileSafePattern("foo\\.bar")).toBeInstanceOf(RegExp)
    expect(compileSafePattern("github\\.com/.*/issues")).toBeInstanceOf(RegExp)
  })

  it("returns null for invalid regex", () => {
    expect(compileSafePattern("admin[")).toBeNull()
  })

  it("returns null for empty or oversized patterns", () => {
    expect(compileSafePattern("")).toBeNull()
    expect(compileSafePattern("a".repeat(513))).toBeNull()
  })

  it("rejects classic ReDoS shapes", () => {
    expect(compileSafePattern("(a+)+$")).toBeNull()
    expect(compileSafePattern("([a-z]*)*")).toBeNull()
    expect(compileSafePattern("(a|aa)+b")).toBeNull()
    expect(compileSafePattern(".*.*=.*")).toBeInstanceOf(RegExp) // linear, allowed
  })

  it("does not hang on adversarial pattern + input", () => {
    const start = Date.now()
    matchesUserPattern(`https://example.com/${"a".repeat(5000)}!`, "(a+)+$")
    expect(Date.now() - start).toBeLessThan(200)
  })
})

describe("matchesUserPattern", () => {
  it("matches via regex when pattern is valid", () => {
    expect(
      matchesUserPattern("https://login.example.com/", "^https://login\\.")
    ).toBe(true)
  })

  it("falls back to substring on invalid regex", () => {
    expect(matchesUserPattern("https://x.com/admin[panel", "admin[")).toBe(true)
    expect(matchesUserPattern("https://x.com/admin", "admin[")).toBe(false)
  })

  it("falls back to substring on unsafe regex", () => {
    expect(matchesUserPattern("literal (a+)+ text", "(a+)+")).toBe(true)
    expect(matchesUserPattern("https://safe.com", "(a+)+")).toBe(false)
  })

  it("caps tested input length", () => {
    const longUrl = `https://example.com/?q=${"x".repeat(10000)}end`
    // "end" sits beyond the cap — pattern must not see it
    expect(matchesUserPattern(longUrl, "end$")).toBe(false)
  })
})

describe("profilePatternMatchesUrl", () => {
  it("ignores a leading scheme", () => {
    expect(
      profilePatternMatchesUrl("https://bank.com/*", "https://bank.com/a")
    ).toBe(true)
    expect(
      profilePatternMatchesUrl("https://bank.com", "https://bank.com/")
    ).toBe(true)
  })

  it("matches host:port patterns on that port only", () => {
    expect(
      profilePatternMatchesUrl("localhost:3000", "http://localhost:3000/x")
    ).toBe(true)
    expect(
      profilePatternMatchesUrl("localhost:3000", "http://localhost:4000/x")
    ).toBe(false)
    expect(
      profilePatternMatchesUrl(
        "localhost:3000/api/*",
        "http://localhost:3000/api/v1"
      )
    ).toBe(true)
    expect(
      profilePatternMatchesUrl("localhost", "http://localhost:3000/")
    ).toBe(true)
    expect(profilePatternMatchesUrl("bank.com:443", "https://bank.com/")).toBe(
      true
    )
  })

  it("lets *.domain cover the bare domain too", () => {
    expect(profilePatternMatchesUrl("*.bank.com", "https://bank.com/")).toBe(
      true
    )
    expect(
      profilePatternMatchesUrl("*.bank.com", "https://www.bank.com/")
    ).toBe(true)
    expect(
      profilePatternMatchesUrl("*.bank.com", "https://bank.com.evil.org/")
    ).toBe(false)
    expect(
      profilePatternMatchesUrl("*.bank.com", "https://evilbank.com/")
    ).toBe(false)
    expect(
      profilePatternMatchesUrl("*.bank.com/app/*", "https://bank.com/app/x")
    ).toBe(true)
  })

  it("keeps wildcard paths from covering sibling prefixes", () => {
    expect(
      profilePatternMatchesUrl(
        "example.com/private/*",
        "https://example.com/private-notes"
      )
    ).toBe(false)
    expect(
      profilePatternMatchesUrl(
        "example.com/private/*",
        "https://example.com/private/a"
      )
    ).toBe(true)
  })
})
