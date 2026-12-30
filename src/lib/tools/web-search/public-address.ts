import { classifyEndpointScope } from "@/lib/providers/endpoint-scope"

/**
 * Whether a search result may be opened: only a site with a public name. A
 * bare address is refused as a whole, since a page is never found under one
 * and the ways to write a private one are many. A public name can still point
 * at a private address; extensions are not told where a name leads.
 */
export const isPublicSite = (url: string): boolean => {
  if (classifyEndpointScope(url) !== "remote") return false
  const { hostname } = new URL(url)
  return !hostname.startsWith("[") && !/^[\d.]+$/.test(hostname)
}
