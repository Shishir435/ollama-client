import { z } from "zod"
import { defineKeyedJsonSearch, jsonPost, ResultListSchema } from "./keyed-json"

export const perplexityBackend = defineKeyedJsonSearch({
  id: "perplexity",
  name: "Perplexity",
  baseUrl: "https://api.perplexity.ai/search",
  supports: { safeSearch: false, timeRange: true },
  schema: ResultListSchema,
  itemSchema: z.object({
    title: z.string(),
    url: z.string(),
    snippet: z.string().optional().catch(undefined),
    date: z.string().optional().catch(undefined)
  }),
  request: (_url, q, count, key) =>
    jsonPost(
      { Authorization: `Bearer ${key}` },
      {
        query: q.query,
        max_results: count,
        search_recency_filter: q.timeRange
      }
    ),
  entries: (payload) => payload.results,
  project: ({ title, url, snippet, date }) => ({
    title,
    url,
    snippet,
    publishedAt: date
  })
})
