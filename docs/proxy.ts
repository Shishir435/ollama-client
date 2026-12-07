/**
 * Vercel Routing Middleware for the documentation site.
 *
 * It exists for one structural reason: Vercel evaluates `vercel.json` rewrites
 * after the filesystem, so nothing declared there can change the response for a
 * path that is a built file. Every documentation page is a built file, which is
 * why `Accept`-based content negotiation, a machine-readable 404 and JSON API
 * errors have to be decided here, before static serving.
 *
 * All of the behaviour lives in `src/lib/agent-routing.ts` so it can be tested
 * without a deployment; this file is the adapter. A thrown error falls through
 * to normal static serving rather than taking the site down with it.
 *
 * Every relative import here carries an explicit extension. Vercel transpiles
 * this entrypoint in place rather than bundling it, so the specifiers reach
 * Node's ESM resolver verbatim: an extensionless `./src/lib/agent-routing`
 * typechecks under `moduleResolution: "bundler"` and then fails the deployed
 * site with `ERR_MODULE_NOT_FOUND` on every request, because the middleware
 * crashing takes the response with it.
 */
import { next, rewrite } from "@vercel/functions"

import { resolveRequest } from "./src/lib/agent-routing.js"
import { DOC_ORDER } from "./src/seo/doc-ia.mjs"
import {
  LEGACY_FILE_REDIRECTS,
  LEGACY_REDIRECTS
} from "./src/seo/legacy-redirects.mjs"
import { resolveSiteUrl } from "./src/seo/site-url.mjs"

const legacyRedirects = { ...LEGACY_REDIRECTS, ...LEGACY_FILE_REDIRECTS }

export const config = {
  runtime: "nodejs",
  /*
   * Markdown files enter for redirects and canonical headers. The legacy HTML
   * paths and sitemap need explicit matches because dotted paths are otherwise skipped.
   *
   * `/api` is listed separately and unconditionally, because that exclusion
   * would otherwise hand `/api/models.json` to static serving and answer a
   * machine with an HTML 404 — the one thing the JSON error contract promises
   * never happens under `/api`.
   */
  matcher: [
    "/",
    "/api",
    "/api/:path*",
    "/architecture.html",
    "/ollama-setup-guide.html",
    "/privacy-policy.html",
    "/sitemap.xml",
    "/:path*.md",
    "/((?!_astro/|assets/|og/|\\.well-known/|reference/|[^/]*\\.[^/]+$).*)"
  ]
}

const canonicalMarkdownHeaders = (path: string) => {
  const slug = path.slice(1, -".md".length)
  if (slug !== "index" && !DOC_ORDER.includes(slug)) return undefined
  const canonical = new URL(
    slug === "index" ? "/" : `/${slug}/`,
    resolveSiteUrl()
  )
  return { Link: `<${canonical.href}>; rel="canonical"` }
}

export default function proxy(request: Request): Response {
  try {
    const { pathname, search } = new URL(request.url)
    const decision = resolveRequest({
      pathname,
      method: request.method.toUpperCase(),
      accept: request.headers.get("accept"),
      markdownSlugs: DOC_ORDER,
      legacyRedirects
    })

    if (decision.kind === "rewrite") {
      return rewrite(new URL(decision.destination, request.url), {
        headers: canonicalMarkdownHeaders(decision.destination)
      })
    }

    if (decision.kind === "redirect") {
      return new Response(null, {
        status: decision.status,
        headers: {
          Location: decision.location + search,
          Vary: "Accept, Accept-Encoding",
          "Cache-Control": "public, max-age=3600"
        }
      })
    }

    if (decision.kind === "respond") {
      return new Response(decision.status === 204 ? null : decision.body, {
        status: decision.status,
        headers: decision.headers
      })
    }

    return pathname.endsWith(".md")
      ? next({ headers: canonicalMarkdownHeaders(pathname) })
      : next()
  } catch (error) {
    console.error("routing middleware failed", error)
    return next()
  }
}
