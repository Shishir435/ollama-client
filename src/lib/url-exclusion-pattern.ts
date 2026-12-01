import { compileSafePattern, matchesUserPattern } from "@/lib/url-pattern"

/**
 * User-facing URL exclusion patterns.
 *
 * Three shapes are accepted, so nobody has to write a regular expression:
 *
 * - A plain domain (`bank.com`) matches that host and every subdomain of it.
 * - A wildcard pattern (`*.example.com`, `example.com/private/*`) where `*`
 *   stands for any text. A leading `*.` also covers the bare domain, and a
 *   path always matches as a prefix.
 * - A bare word with no dot, slash or wildcard (`localhost`, `admin`) matches
 *   anywhere in the address, which is how every plain entry behaved when
 *   patterns were regular expressions.
 *
 * Patterns that already are regular expressions (a leading `^`, backslashes,
 * groups, classes, `.*`) keep running as regular expressions, through the
 * guarded matcher, so `DEFAULT_EXCLUDE_URLS` means what it always meant. A
 * plain pattern is matched both ways, so it never excludes less than it did.
 * Nothing here rewrites a stored pattern.
 */

const MAX_WILDCARDS = 6
const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//

/** Characters and shapes that only a regular expression would contain. */
const REGEX_SHAPE = /^\^|[\\()[\]{}|+$]|\.[*+?]/

/** True when a pattern is written as a regular expression. */
export const isRegexUrlPattern = (pattern: string): boolean =>
  REGEX_SHAPE.test(pattern)

const escapeRegex = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `*` becomes "any text"; everything else is literal. */
const globToSource = (glob: string): string =>
  glob.split("*").map(escapeRegex).join(".*")

interface ParsedSimplePattern {
  kind: "bare" | "address"
  /** Lowercased host part; empty for a bare word. */
  host: string
  /** Path part without its leading slash; empty when the host is the whole pattern. */
  path: string
  /** The lowercased pattern, for bare-word matching. */
  text: string
}

const parseSimplePattern = (pattern: string): ParsedSimplePattern => {
  const text = pattern.trim().toLowerCase()
  const withoutScheme = text.replace(SCHEME_PREFIX, "")
  const slash = withoutScheme.indexOf("/")
  const host = slash === -1 ? withoutScheme : withoutScheme.slice(0, slash)
  const path = slash === -1 ? "" : withoutScheme.slice(slash + 1)
  const isBare =
    !SCHEME_PREFIX.test(text) &&
    slash === -1 &&
    !host.includes(".") &&
    !host.includes("*")
  return { kind: isBare ? "bare" : "address", host, path, text }
}

const hostMatches = (hostPattern: string, hostnames: string[]): boolean => {
  if (!hostPattern) return false
  if (!hostPattern.includes("*")) {
    return hostnames.some(
      (host) => host === hostPattern || host.endsWith(`.${hostPattern}`)
    )
  }
  const sources = [globToSource(hostPattern)]
  // `*.example.com` also covers example.com itself: over-excluding is safe.
  if (hostPattern.startsWith("*.")) {
    sources.push(globToSource(hostPattern.slice(2)))
  }
  return sources.some((source) => {
    const regex = compileSafePattern(`^${source}$`)
    return regex ? hostnames.some((host) => regex.test(host)) : false
  })
}

const pathMatches = (pathPattern: string, pathAndQuery: string): boolean => {
  if (!pathPattern) return true
  const regex = compileSafePattern(`^/${globToSource(pathPattern)}`)
  return regex ? regex.test(pathAndQuery) : false
}

const matchesSimplePattern = (url: string, pattern: string): boolean => {
  const parsed = parseSimplePattern(pattern)
  if (!parsed.text) return false
  if (parsed.kind === "bare") return url.toLowerCase().includes(parsed.text)
  if ((parsed.text.match(/\*/g)?.length ?? 0) > MAX_WILDCARDS) return false
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return url.toLowerCase().includes(parsed.text)
  }
  const hostnames = [target.hostname.toLowerCase(), target.host.toLowerCase()]
  return (
    hostMatches(parsed.host, hostnames) &&
    pathMatches(parsed.path, `${target.pathname}${target.search}`.toLowerCase())
  )
}

/**
 * Whether `url` is excluded by one pattern. Regular expressions keep their
 * original guarded, match-anywhere behaviour; everything else is read as a
 * domain or wildcard address and also still matched the old way, so the new
 * reading can only add exclusions: a stored `/login`, `192.168.` or
 * `bank.co` keeps excluding everything it excluded before.
 */
export const matchesExclusionPattern = (
  url: string,
  pattern: string
): boolean =>
  isRegexUrlPattern(pattern)
    ? matchesUserPattern(url, pattern)
    : matchesSimplePattern(url, pattern) ||
      (pattern.trim() !== "" && matchesUserPattern(url, pattern))

export type UrlPatternProblem = "empty" | "invalid" | "too_broad"

/**
 * Why a pattern can't be saved, or null when it can. A regular expression must
 * still compile; a plain or wildcard pattern only needs to be a single token,
 * and a lone `*` would silently exclude every page.
 */
export const validateExclusionPattern = (
  pattern: string
): UrlPatternProblem | null => {
  const trimmed = pattern.trim()
  if (!trimmed) return "empty"
  if (isRegexUrlPattern(trimmed)) {
    try {
      new RegExp(trimmed)
      return null
    } catch {
      return "invalid"
    }
  }
  if (/\s/.test(trimmed)) return "invalid"
  if (/^\*+$/.test(trimmed.replace(SCHEME_PREFIX, ""))) return "too_broad"
  return null
}
