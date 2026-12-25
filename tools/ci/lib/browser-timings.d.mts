export interface BrowserTimings {
  projectFallbackMs: Record<string, number>
  tests: Record<string, { medianMs: number; sampleCount: number }>
}

export function mergeTimings(
  previous: Pick<BrowserTimings, "tests">,
  durations: Map<string, number[]>
): BrowserTimings
