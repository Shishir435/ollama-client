const TAKEN_KEY = "selection-handoffs-taken"
const KEPT = 20

const takenIds = (): string[] => {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(TAKEN_KEY) ?? "[]")
    return Array.isArray(ids) ? ids : []
  } catch {
    return []
  }
}

/**
 * Which selections a chat has used, by id and never by text. Every page of the
 * extension reads the same list. What is still stored cannot tell this: a newer
 * selection replaces one that no chat has used yet.
 */
export const isHandoffTaken = (id: string): boolean => takenIds().includes(id)

/**
 * Whether an id can be added, tried with something as long as an entry. When it
 * cannot, the list says nothing about what other pages used.
 */
export const canRecordHandoffs = (): boolean => {
  const probeKey = `${TAKEN_KEY}-probe`
  try {
    localStorage.setItem(probeKey, "-".repeat(40))
    localStorage.removeItem(probeKey)
    return true
  } catch {
    return false
  }
}

export const markHandoffTaken = (id: string): void => {
  try {
    localStorage.setItem(
      TAKEN_KEY,
      JSON.stringify([...takenIds().slice(1 - KEPT), id])
    )
  } catch {
    /** `canRecordHandoffs` tells the next page not to rely on the list. */
  }
}
