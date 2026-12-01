import { useCallback, useEffect, useRef, useState } from "react"

/** The scope of a composer with no chat yet. */
export const DRAFT_SCOPE = "__draft__"

/**
 * State kept per scope, with one scope visible at a time.
 *
 * Staged attachments belong to the chat they were added in: leaving a chat
 * hides them, coming back shows them again. Whatever was staged before any
 * chat existed is adopted by the first chat to become current, the way the
 * text draft is, so a send that creates the chat does not strand it.
 *
 * The setter takes the whole map because async work finishes after the
 * scope has changed and has to find its own entry, not the visible one.
 */
export const useScopedState = <V>(scope: string) => {
  const [byScope, setByScope] = useState<ReadonlyMap<string, V>>(
    () => new Map()
  )
  const [seenScope, setSeenScope] = useState(scope)
  let visible = byScope
  if (seenScope !== scope) {
    setSeenScope(scope)
    const parked = byScope.get(DRAFT_SCOPE)
    if (
      seenScope === DRAFT_SCOPE &&
      parked !== undefined &&
      !byScope.has(scope)
    ) {
      const next = new Map(byScope)
      next.delete(DRAFT_SCOPE)
      next.set(scope, parked)
      visible = next
      setByScope(next)
    }
  }
  const latestScope = useRef(scope)
  useEffect(() => {
    latestScope.current = scope
  }, [scope])

  /** Where work started in `scope` should land now that adoption may have moved it. */
  const resolveScope = useCallback(
    (started: string) =>
      started === DRAFT_SCOPE && latestScope.current !== DRAFT_SCOPE
        ? latestScope.current
        : started,
    []
  )

  return {
    scoped: visible.get(scope),
    all: visible,
    setByScope,
    resolveScope
  }
}
