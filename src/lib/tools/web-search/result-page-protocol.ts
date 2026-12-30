/** Asks the page-level host to fetch a search result and return its text. */
export const RESULT_PAGE_REQUEST = "web-result-page-request"

/** How long one page may take before the answer goes on without it. */
export const RESULT_PAGE_TIMEOUT_MS = 5_000

export type ResultPageResponse =
  | { ok: true; text: string }
  | { ok: false; error: string }
