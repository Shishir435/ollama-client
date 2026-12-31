interface Line {
  text: string
  next?: Line
}

/** Lines found once in both texts say for certain where the two meet. */
const anchorsBetween = (
  before: string[],
  after: string[]
): Array<[number, number]> => {
  const once = (lines: string[]) => {
    const places = new Map<string, number>()
    lines.forEach((line, index) => {
      if (line) places.set(line, places.has(line) ? -1 : index)
    })
    return places
  }
  const places = once(before)
  const pairs: Array<[number, number]> = []
  for (const [line, index] of once(after)) {
    const place = places.get(line) ?? -1
    if (index >= 0 && place >= 0) pairs.push([place, index])
  }
  /** The longest run that is in the same order in both. */
  const tails: number[] = []
  const previous: number[] = []
  pairs.forEach(([place], pair) => {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (pairs[tails[middle]][0] < place) low = middle + 1
      else high = middle
    }
    previous[pair] = low > 0 ? tails[low - 1] : -1
    tails[low] = pair
  })
  const run: Array<[number, number]> = []
  for (let at = tails.at(-1) ?? -1; at >= 0; at = previous[at])
    run.push(pairs[at])
  return run.reverse()
}

/**
 * Joins what a page shows from one moment to the next. A feed can drop the rows
 * above when it loads the ones below, so no single reading has them all. Lines
 * keep the page's order, and a line that is repeated on the page, such as
 * "Reply", stays with each row that has it.
 */
export class MergedText {
  private readonly head: Line = { text: "" }
  private last: string[] = []
  private nodes: Line[] = []
  /** Characters held so far. */
  length = 0

  /** Adds a reading. Says whether it had lines the one before did not. */
  add(text: string): boolean {
    const lines = text.split("\n")
    const { last, nodes } = this
    const kept = new Map<number, number>()
    for (const [place, index] of anchorsBetween(last, lines)) {
      if (kept.has(index)) continue
      kept.set(index, place)
      for (const step of [-1, 1]) {
        let from = place + step
        let to = index + step
        while (
          from >= 0 &&
          from < last.length &&
          to >= 0 &&
          to < lines.length &&
          !kept.has(to) &&
          last[from] === lines[to]
        ) {
          kept.set(to, from)
          from += step
          to += step
        }
      }
    }

    let grew = false
    const next: Line[] = []
    lines.forEach((line, index) => {
      const place = kept.get(index)
      if (place !== undefined) {
        next.push(nodes[place])
        return
      }
      if (line) grew = true
      this.length += line.length + 1
      let after = next.at(-1)
      if (index === 0 || kept.has(index - 1)) {
        /** After whatever stood here before, which was further up the page. */
        let upcoming = index
        while (upcoming < lines.length && !kept.has(upcoming)) upcoming++
        after = nodes[(kept.get(upcoming) ?? last.length) - 1]
      }
      after ??= this.head
      const added: Line = { text: line, next: after.next }
      after.next = added
      next.push(added)
    })
    this.last = lines
    this.nodes = next
    return grew
  }

  toString(): string {
    const lines: string[] = []
    for (let line = this.head.next; line; line = line.next)
      if (line.text || lines.at(-1)) lines.push(line.text)
    return lines.join("\n").trim()
  }
}
