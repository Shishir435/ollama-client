import { z } from "zod"
import {
  defineKeyedJsonSearch,
  DescribedResultSchema,
  fromDescribedResult,
  jsonPost
} from "./keyed-json"

export const jinaBackend = defineKeyedJsonSearch({
  id: "jina",
  name: "Jina",
  baseUrl: "https://s.jina.ai/",
  supports: { safeSearch: false, timeRange: false },
  schema: z.object({ data: z.array(z.unknown()) }),
  itemSchema: DescribedResultSchema,
  request: (_url, q, count, key) =>
    jsonPost(
      {
        Authorization: `Bearer ${key}`,
        "X-Respond-With": "no-content"
      },
      { q: q.query, num: count, hl: q.lang }
    ),
  entries: (payload) => payload.data,
  project: fromDescribedResult
})
