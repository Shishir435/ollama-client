import { describe, expect, it } from "vitest"
import { type FindItem, passageRanker } from "../rank-passages"

const item = (
  id: number,
  text: string,
  extra: Partial<FindItem> = {}
): FindItem => ({
  id,
  key: `0:1:${id}`,
  frameId: 0,
  text,
  heading: "",
  embedText: text,
  minor: false,
  away: 0,
  ...extra
})

/** A vector whose dot product with `QUERY` is the given closeness. */
const close = (similarity: number) => [similarity, 0]
const QUERY = [1, 0]

const rankPassages = (
  query: string,
  items: FindItem[],
  known: ReadonlyMap<string, ArrayLike<number>>,
  vector?: number[]
) => passageRanker(query, items)(known, vector)

const page = [
  item(0, "Bakers refrigerate the shaped dough until morning."),
  item(1, "Bake the loaf straight from cold at breakfast."),
  item(2, "Wash the bowl by hand."),
  item(3, "The oven must be hot."),
  item(4, "Contact the bakery about the oven", { minor: true })
]
const vectors = new Map([
  [page[0].embedText, close(0.6)],
  [page[1].embedText, close(0.5)],
  [page[2].embedText, close(0.32)],
  [page[3].embedText, close(0.1)]
])
const ids = (query: string, vector?: number[], known = vectors) =>
  rankPassages(query, page, known, vector).map((match) => match.item.id)

describe("passageRanker", () => {
  it("shows passages close in meaning, and leaves out the far weaker ones", () => {
    expect(ids("putting it in the fridge", QUERY)).toEqual([0, 1])
  })

  it("shows nothing when nothing on the page is close", () => {
    const far = new Map([...vectors].map(([text]) => [text, close(0.2)]))
    expect(ids("cheap flights", QUERY, far)).toEqual([])
  })

  it("always shows the exact words, however far they are in meaning", () => {
    const [first] = rankPassages("oven must be", page, vectors, QUERY)
    expect(first).toMatchObject({ item: { id: 3 }, worded: true })
  })

  it("lets a fitting heading lift the passage below it a little", () => {
    const [plain, titled] = [
      item(5, "It takes a night.", { heading: "Flour" }),
      item(6, "It takes one night.", { heading: "Cold storage" })
    ]
    const known = new Map([
      [plain.embedText, close(0.5)],
      [titled.embedText, close(0.45)],
      ["Cold storage", close(0.8)],
      ["Flour", close(0)]
    ])
    const found = rankPassages("fridge", [plain, titled], known, QUERY)
    expect(found.map(({ item: { id } }) => id)).toEqual([6, 5])
  })

  it("goes by the words until the search has a meaning", () => {
    const found = rankPassages("oven", page, new Map())
    expect(found.map(({ item: { id } }) => id).sort()).toEqual([3, 4])
    expect(found.every(({ worded }) => worded)).toBe(true)
    expect(ids("fridge")).toEqual([])
  })

  it("drops a menu that shares some words once meaning counts", () => {
    expect(ids("bakery oven phone", QUERY)).not.toContain(4)
  })

  it("keeps passages that share the words while they are still unread", () => {
    const unread = new Map([[page[0].embedText, close(0.6)]])
    expect(ids("breakfast loaf", QUERY, unread)).toEqual(
      expect.arrayContaining([0, 1])
    )
  })
})
