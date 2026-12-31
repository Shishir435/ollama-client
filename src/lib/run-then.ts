/**
 * Runs `after` once `run` has settled, whether it worked or not.
 *
 * A `try … finally` written inside a component makes React Compiler skip the
 * whole component, which then redraws all of its children on every render.
 */
export const runThen = async <T>(
  run: () => Promise<T>,
  after: () => void
): Promise<T> => {
  try {
    return await run()
  } finally {
    after()
  }
}
