/**
 * Shared, guarded matching for user-authored URL patterns.
 *
 * User patterns reach three matchers (exclusion list, site overrides,
 * per-site profiles). All regex compilation for those goes through
 * `compileSafePattern` so a single pathological pattern cannot hang the
 * content script (catastrophic backtracking) or blow up on compile.
 *
 * Exclusion-style matching is deliberately match-anywhere, not anchored:
 * an exclusion pattern that matches too much reads fewer pages (fail-safe);
 * anchoring would silently narrow user exclusions and fail open.
 */

const MAX_PATTERN_LENGTH = 512
const MAX_TEST_INPUT_LENGTH = 2048

/**
 * Heuristic for patterns with exponential backtracking potential:
 * a quantified group/class that itself ends in a quantifier, e.g. (a+)+,
 * (a|aa)*, ([a-z]*)+. Star-height > 1 approximation — rejects the classic
 * ReDoS shapes while accepting normal URL patterns.
 */
const NESTED_QUANTIFIER = /[*+?}][)\]]*[*+?{]|\)[*+?{]/

/**
 * Compile a user pattern to a RegExp, or return null when the pattern is
 * invalid or too dangerous to run against untrusted-length input.
 */
export const compileSafePattern = (
  pattern: string,
  flags?: string
): RegExp | null => {
  if (!pattern || pattern.length > MAX_PATTERN_LENGTH) return null
  if (NESTED_QUANTIFIER.test(pattern)) return null
  try {
    return new RegExp(pattern, flags)
  } catch {
    return null
  }
}

/** Cap the tested string so linear-time patterns stay cheap on huge URLs. */
const capInput = (value: string): string =>
  value.length > MAX_TEST_INPUT_LENGTH
    ? value.slice(0, MAX_TEST_INPUT_LENGTH)
    : value

/**
 * Match a URL (or domain) against one user pattern: regex when compilable
 * and safe, plain substring otherwise. Match-anywhere semantics.
 */
export const matchesUserPattern = (value: string, pattern: string): boolean => {
  const input = capInput(value)
  const regex = compileSafePattern(pattern)
  if (regex) return regex.test(input)
  return input.includes(pattern)
}

const wildcardToRegExp = (pattern: string): RegExp => {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[|\\{}()[\]^$+?.]/g, "\\$&"))
    .join(".*")
  return new RegExp(`^${escaped}`, "i")
}

const looksLikeExplicitRegExp = (pattern: string): boolean =>
  /[\\^$+?()[\]{}|]/.test(pattern)

/**
 * Match a site-rule pattern the way the Site rules page describes it: a plain
 * domain covers its subdomains, `*` stands for any text and a path matches as
 * a prefix. Explicit regular expressions still run through the guarded
 * compiler.
 */
export const profilePatternMatchesUrl = (
  pattern: string,
  url: string
): boolean => {
  const trimmed = pattern.trim()
  if (!trimmed || !url) return false

  try {
    const parsed = new URL(url)
    const hostname = parsed.hostname.toLowerCase()
    const target = `${hostname}${parsed.pathname}`.toLowerCase()
    const lowerPattern = trimmed.toLowerCase()

    if (!lowerPattern.includes("/") && !lowerPattern.includes("*")) {
      if (hostname === lowerPattern || hostname.endsWith(`.${lowerPattern}`)) {
        return true
      }
      return false
    }

    if (wildcardToRegExp(lowerPattern).test(target)) {
      return true
    }
  } catch {
    if (wildcardToRegExp(trimmed.toLowerCase()).test(url.toLowerCase())) {
      return true
    }
  }

  if (looksLikeExplicitRegExp(trimmed)) {
    return compileSafePattern(trimmed, "i")?.test(url) ?? false
  }

  return false
}
