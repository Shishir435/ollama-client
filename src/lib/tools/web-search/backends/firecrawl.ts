import { z } from "zod"
import {
  defineKeyedJsonSearch,
  DescribedResultSchema,
  fromDescribedResult,
  jsonPost
} from "./keyed-json"

export const firecrawlBackend = defineKeyedJsonSearch({
  id: "firecrawl",
  name: "Firecrawl",
  baseUrl: "https://api.firecrawl.dev/v2/search",
  supports: { safeSearch: true, timeRange: true },
  schema: z.object({
    success: z.literal(true),
    data: z.object({ web: z.array(z.unknown()).optional() })
  }),
  itemSchema: DescribedResultSchema,
  request: (_url, q, count, key) =>
    jsonPost(
      { Authorization: `Bearer ${key}` },
      {
        query: q.query,
        limit: count,
        sources: ["web"],
        highlights: false,
        /** Firecrawl applies its binary filter for both enabled levels. */
        safe: q.safeSearch !== "off",
        tbs: q.timeRange && `qdr:${q.timeRange[0]}`
      }
    ),
  entries: (payload) => payload.data.web ?? [],
  project: fromDescribedResult
})
