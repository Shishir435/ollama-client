/** About 10 MB at most, for passages of the usual length. */
const LIMIT = 2000

/**
 * What passages mean, kept while the panel is open, so that searching a page
 * again or coming back to it does not read all of it again. Nothing is saved.
 */
class PassageMemory {
  private readonly vectors = new Map<string, Float32Array>()

  get(text: string): Float32Array | undefined {
    const vector = this.vectors.get(text)
    if (vector) this.set(text, vector)
    return vector
  }

  /** The ones used longest ago make room. */
  set(text: string, vector: Float32Array): void {
    this.vectors.delete(text)
    this.vectors.set(text, vector)
    if (this.vectors.size <= LIMIT) return
    const oldest = this.vectors.keys().next()
    if (!oldest.done) this.vectors.delete(oldest.value)
  }

  clear(): void {
    this.vectors.clear()
  }
}

export const passageMemory = new PassageMemory()
