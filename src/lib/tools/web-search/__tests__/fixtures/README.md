Bing and Sogou HTML fixtures are trimmed from Chrome User-Agent requests on
2026-12-04. Bing used `q=SQLite documentation&cc=US&setlang=en-US`. Sogou used
`keyword=SQLite` on its mobile results endpoint. Tracking parameters and
unrelated markup were removed. The SearXNG JSON comes from a local instance
with JSON enabled and Bing selected as its upstream engine.

The keyed API fixtures use synthetic SQLite results in the documented wire
formats. No authenticated live responses were available.

- [Brave](https://api-dashboard.search.brave.com/app/documentation/web-search/responses)
- [Exa](https://exa.ai/docs/reference/search)
- [Firecrawl](https://docs.firecrawl.dev/api-reference/endpoint/search)
- [Jina AI](https://github.com/jina-ai/meta-prompt/blob/main/v1.txt)
- [Kagi](https://help.kagi.com/kagi/api/search-legacy.html)
- [Keenable](https://docs.keenable.ai/api-reference/search)
- [Ollama](https://docs.ollama.com/capabilities/web-search)
- [Perplexity](https://docs.perplexity.ai/api-reference/search-post)
- [Serper](https://serper.dev/)
- [Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search)
