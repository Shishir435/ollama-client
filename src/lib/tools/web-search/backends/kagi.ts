import { z } from "zod"
import { defineKeyedJsonSearch } from "./keyed-json"

export const kagiBackend = defineKeyedJsonSearch({
  id: "kagi",
  name: "Kagi",
  baseUrl: "https://kagi.com/api/v0/search",
  supports: { safeSearch: false, timeRange: false },
  schema: z.object({ data: z.array(z.unknown()) }),
  itemSchema: z.object({
    t: z.literal(0),
    title: z.string(),
    url: z.string(),
    snippet: z.string().optional().catch(undefined)
  }),
  request: (url, q, count, key) => {
    url.searchParams.set("q", q.query)
    url.searchParams.set("limit", String(count))
    return { headers: { Authorization: `Bot ${key}` } }
  },
  entries: (payload) => payload.data,
  project: ({ title, url, snippet }) => ({ title, url, snippet })
})
