import { z } from "zod"
import { defineKeyedJsonSearch, jsonPost } from "./keyed-json"

export const serperBackend = defineKeyedJsonSearch({
  id: "serper",
  name: "Serper",
  baseUrl: "https://google.serper.dev/search",
  supports: { safeSearch: false, timeRange: false },
  schema: z.object({ organic: z.array(z.unknown()) }),
  itemSchema: z.object({
    title: z.string(),
    link: z.string(),
    snippet: z.string().optional().catch(undefined)
  }),
  request: (_url, q, count, key) =>
    jsonPost({ "X-API-KEY": key }, { q: q.query, num: count, hl: q.lang }),
  entries: (payload) => payload.organic,
  project: ({ title, link, snippet }) => ({ title, url: link, snippet })
})
