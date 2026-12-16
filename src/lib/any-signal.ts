/**
 * `AbortSignal.any` for the Firefox floor: Firefox 114 lacks it, so a call
 * there throws before the work starts. Aborts once any source aborts, with
 * that source's reason. Listeners go away when the combined signal aborts.
 */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  const combined = new AbortController()
  for (const source of signals) {
    if (source.aborted) {
      combined.abort(source.reason)
      break
    }
    source.addEventListener("abort", () => combined.abort(source.reason), {
      once: true,
      signal: combined.signal
    })
  }
  return combined.signal
}
