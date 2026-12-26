import { useCallback, useEffect, useRef, useState } from "react"

/** The scope of a composer with no chat yet. */
export const DRAFT_SCOPE = "__draft__"

/**
 * State kept per scope, with one scope visible at a time.
 *
 * Staged attachments belong to the chat they were added in: leaving a chat
 * hides them, coming back shows them again. Whatever was staged before any
 * chat existed is adopted by the chat created from it (`adoptDraft`), so a
 * send that creates the chat does not strand it. A temporary chat that is kept
 * hands its own over the same way. Opening an existing chat
 * adopts nothing. Work still running in the draft lands where the draft went.
 *
 * The setter takes the whole map because async work finishes after the
 * scope has changed and has to find its own entry, not the visible one.
 */
export const useScopedState = <V>(scope: string, adoptDraft = false) => {
  const [byScope, setByScope] = useState<ReadonlyMap<string, V>>(
    () => new Map()
  )
  const [seenScope, setSeenScope] = useState(scope)
  const [adoptedInto, setAdoptedInto] = useState<string | null>(null)
  let visible = byScope
  if (seenScope !== scope) {
    setSeenScope(scope)
    if (scope === DRAFT_SCOPE) setAdoptedInto(null)
    else if (adoptDraft) {
      if (seenScope === DRAFT_SCOPE) setAdoptedInto(scope)
      const parked = byScope.get(seenScope)
      if (parked !== undefined && !byScope.has(scope)) {
        const next = new Map(byScope)
        next.delete(seenScope)
        next.set(scope, parked)
        visible = next
        setByScope(next)
      }
    }
  }
  const adopted = useRef(adoptedInto)
  useEffect(() => {
    adopted.current = adoptedInto
  }, [adoptedInto])

  /** Where work started in `started` should land: the adopting chat, if the draft was adopted. */
  const resolveScope = useCallback(
    (started: string) =>
      started === DRAFT_SCOPE && adopted.current !== null
        ? adopted.current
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
