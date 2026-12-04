import { z } from "zod"
import type { WebSearchTimeRange } from "../types"
import { defineKeyedJsonSearch, jsonPost, ResultListSchema } from "./keyed-json"

const toPublishedAfter = (range?: WebSearchTimeRange): string | undefined => {
  if (!range) return
  const days = { day: 1, week: 7, month: 30, year: 365 }[range]
  return new Date(Date.now() - days * 86_400_000).toISOString()
}

export const exaBackend = defineKeyedJsonSearch({
  id: "exa",
  name: "Exa",
  baseUrl: "https://api.exa.ai/search",
  supports: { safeSearch: false, timeRange: true },
  schema: ResultListSchema,
  itemSchema: z.object({
    title: z.string(),
    url: z.string(),
    highlights: z.array(z.string()).optional().catch(undefined),
    publishedDate: z.string().optional().catch(undefined)
  }),
  request: (_url, q, count, key) =>
    jsonPost(
      { "X-API-Key": key },
      {
        query: q.query,
        numResults: count,
        contents: { highlights: { maxCharacters: 500 } },
        startPublishedDate: toPublishedAfter(q.timeRange)
      }
    ),
  entries: (payload) => payload.results,
  project: ({ title, url, highlights, publishedDate }) => ({
    title,
    url,
    snippet: highlights?.join(" "),
    publishedAt: publishedDate
  })
})
