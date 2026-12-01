/**
 * The part of a page address a selection action may disclose: origin and path.
 * Query strings and fragments routinely carry tokens, search terms and ids, so
 * they never leave the page. Anything that is not http(s) yields nothing.
 */
export const pageUrlForSelectionAction = (url: string): string => {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return ""
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return ""
  }
}
