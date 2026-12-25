const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

/**
 * Adds measured durations to the recorded ones. A pull request's run may cover
 * only some specs, so a test it did not run keeps the timing it had.
 */
export const mergeTimings = (previous, durations) => {
  const tests = { ...previous.tests }
  for (const [key, values] of durations)
    tests[key] = {
      medianMs: Math.round(median(values)),
      sampleCount: values.length
    }

  const byProject = new Map()
  for (const [key, { medianMs }] of Object.entries(tests)) {
    const project = key.split("|")[0]
    byProject.set(project, [...(byProject.get(project) ?? []), medianMs])
  }
  return {
    projectFallbackMs: Object.fromEntries(
      [...byProject].map(([project, values]) => [project, median(values)])
    ),
    tests: Object.fromEntries(
      Object.entries(tests).sort(([left], [right]) => left.localeCompare(right))
    )
  }
}
