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

/** False when the list cannot be written, so other pages will not know. */
export const markHandoffTaken = (id: string): boolean => {
  try {
    localStorage.setItem(
      TAKEN_KEY,
      JSON.stringify([...takenIds().slice(1 - KEPT), id])
    )
    return true
  } catch {
    return false
  }
}
