import { z } from "zod"
import type {
  WebSearchBackend,
  WebSearchQuery,
  WebSearchResult
} from "../types"
import {
  assertOkResponse,
  clampSearchCount,
  collectSearchResults,
  decodeSearchJson,
  requireApiKey
} from "./shared"

export const ResultListSchema = z.object({ results: z.array(z.unknown()) })

export const DescribedResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  description: z.string().optional().catch(undefined)
})

export const fromDescribedResult = ({
  title,
  url,
  description
}: z.infer<typeof DescribedResultSchema>): Partial<WebSearchResult> => ({
  title,
  url,
  snippet: description
})

export const jsonPost = (
  headers: Record<string, string>,
  body: Record<string, unknown>
): RequestInit => ({
  method: "POST",
  headers: { ...headers, "Content-Type": "application/json" },
  body: JSON.stringify(body)
})

export const defineKeyedJsonSearch = <Payload, Item>({
  id,
  name,
  baseUrl,
  supports,
  schema,
  request,
  entries,
  itemSchema,
  project
}: {
  id: WebSearchBackend["id"]
  name: string
  baseUrl: string
  supports: WebSearchBackend["supports"]
  schema: z.ZodType<Payload>
  request: (
    url: URL,
    q: WebSearchQuery,
    count: number,
    key: string
  ) => RequestInit
  entries: (payload: Payload) => unknown[]
  project: (item: Item) => Partial<WebSearchResult>
  itemSchema: z.ZodType<Item>
}): WebSearchBackend => ({
  id,
  labelKey: `settings.web_search.providers.${id}`,
  access: "api-key",
  fields: ["apiKey"],
  baseUrl,
  supports,
  validateConfig: requireApiKey,
  search: async (q, config, signal) => {
    const count = clampSearchCount(q.count ?? config.count)
    const url = new URL(baseUrl)
    const init = request(
      url,
      { ...q, safeSearch: q.safeSearch ?? config.safeSearch },
      count,
      config.apiKey?.trim() ?? ""
    )
    const headers = new Headers(init.headers)
    headers.set("Accept", "application/json")
    const response = await fetch(url, {
      cache: "no-store",
      ...init,
      headers,
      signal,
      credentials: "omit",
      redirect: "error"
    })
    await assertOkResponse(response, name)
    const data = await decodeSearchJson(response, schema, name)
    return collectSearchResults(entries(data), count, (entry) => {
      const parsed = itemSchema.safeParse(entry)
      if (parsed.success) return project(parsed.data)
    })
  }
})
