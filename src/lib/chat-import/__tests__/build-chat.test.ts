import { describe, expect, it } from "vitest"
import {
  buildChat,
  type Draft,
  newDraft,
  orderTree,
  type SourceNode,
  toMillis
} from "../build-chat"
import { MAX_CHAT_NODES } from "../types"

const text = {
  untitled: "Untitled",
  placeholder: (kind: string, name?: string) =>
    `[no ${kind}${name ? `: ${name}` : ""}]`
}

const tree = (
  nodes: Record<string, Partial<SourceNode>>
): Map<string, SourceNode> =>
  new Map(
    Object.entries(nodes).map(([key, node]) => [key, { children: [], ...node }])
  )
const order = (nodes: Map<string, SourceNode>) =>
  orderTree(nodes).map(({ key, parent }) => [key, parent])

describe("orderTree", () => {
  it("puts parents first whatever order the file has", () => {
    expect(
      order(tree({ c: { parent: "b" }, b: { parent: "a" }, a: {} }))
    ).toEqual([
      ["a", null],
      ["b", "a"],
      ["c", "b"]
    ])
  })

  it("orders branches by date and keeps the file's order for undated ones", () => {
    expect(
      order(
        tree({
          a: { children: ["late", "early"] },
          late: { parent: "a", time: 2 },
          early: { parent: "a", time: 1 }
        })
      ).map(([key]) => key)
    ).toEqual(["a", "early", "late"])
    expect(
      order(
        tree({
          a: { children: ["first", "second"] },
          second: { parent: "a" },
          first: { parent: "a" }
        })
      ).map(([key]) => key)
    ).toEqual(["a", "first", "second"])
  })

  it("keeps every message of loops, lost parents and self-references", () => {
    const nodes = tree({
      loopA: { parent: "loopB", children: ["loopB"] },
      loopB: { parent: "loopA", children: ["loopA"] },
      self: { parent: "self", children: ["self"] },
      orphan: { parent: "gone" },
      listed: {},
      lister: { children: ["listed", "gone"] }
    })
    const ordered = orderTree(nodes)
    expect(ordered.map(({ key }) => key).sort()).toEqual(
      [...nodes.keys()].sort()
    )
    const seen = new Set<string>()
    for (const { key, parent } of ordered) {
      if (parent !== null) expect(seen.has(parent)).toBe(true)
      seen.add(key)
    }
    expect(ordered).toContainEqual(
      expect.objectContaining({ key: "listed", parent: "lister" })
    )
  })

  it("walks the longest chain and the widest fan allowed", () => {
    const chain = new Map<string, SourceNode>()
    const fan = new Map<string, SourceNode>([["n0", { children: [] }]])
    for (let i = 0; i < MAX_CHAT_NODES; i++) {
      chain.set(`n${i}`, { parent: `n${i - 1}`, children: [`n${i + 1}`] })
      if (i > 0) fan.set(`n${i}`, { parent: "n0", children: [], time: i })
    }
    const started = performance.now()
    expect(orderTree(chain)).toHaveLength(MAX_CHAT_NODES)
    expect(orderTree(fan)).toHaveLength(MAX_CHAT_NODES)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe("toMillis", () => {
  it("reads every unit and refuses what is not a date", () => {
    const expected = Date.UTC(2024, 5, 1, 10)
    for (const value of [
      expected / 1000,
      String(expected / 1000),
      expected,
      expected * 1e3,
      expected * 1e6,
      "2024-06-01T10:00:00Z"
    ])
      expect(toMillis(value)).toBe(expected)
    for (const value of [0, -1, "", "soon", null, {}, Number.NaN, 9e12])
      expect(toMillis(value)).toBeUndefined()
  })
})

describe("buildChat", () => {
  const draft = (
    role: Draft["role"],
    parent: number | null,
    content: string,
    time?: number
  ): Draft => ({ ...newDraft(role, parent), texts: [content], time })
  const T = Date.UTC(2024, 0, 1)

  it("drops empty messages and hangs their replies one level up", () => {
    const built = buildChat(
      {
        drafts: [
          draft("user", null, "Hi", T),
          draft("assistant", 0, "  ", T + 1),
          draft("user", 1, "Still there?", T + 2)
        ]
      },
      text
    )
    expect(
      built?.chat.messages.map(({ content, parent }) => [content, parent])
    ).toEqual([
      ["Hi", null],
      ["Still there?", 0]
    ])
  })

  it("makes dates rise along a branch and between branches", () => {
    const built = buildChat(
      {
        drafts: [
          draft("user", null, "q", T),
          draft("assistant", 0, "one", T - 5000),
          draft("assistant", 0, "two", T - 9000),
          draft("assistant", 0, "undated")
        ]
      },
      text
    )
    const times = built?.chat.messages.map(({ timestamp }) => timestamp) ?? []
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(new Set(times).size).toBe(4)
  })

  it("opens the branch the file had open, else the newest", () => {
    const drafts = [
      draft("user", null, "q", T),
      draft("assistant", 0, "old", T + 1),
      draft("assistant", 0, "new", T + 2)
    ]
    expect(buildChat({ drafts, openDraft: 1 }, text)?.chat.leaf).toBe(1)
    expect(buildChat({ drafts, openDraft: 0 }, text)?.chat.leaf).toBe(2)
    expect(buildChat({ drafts }, text)?.chat.leaf).toBe(2)
  })

  it("takes a missing title from the first question, on one short line", () => {
    const long = `Line one\n\nline two ${"x".repeat(300)}`
    const title = buildChat({ drafts: [draft("user", null, long)] }, text)?.chat
      .title
    expect(title).toMatch(/^Line one line two x/)
    expect(title?.length).toBeLessThanOrEqual(100)
    expect(
      buildChat({ drafts: [draft("assistant", null, "Hello")] }, text)?.chat
        .title
    ).toBe("Untitled")
  })

  it("notes what is missing and never lets a file name act as Markdown", () => {
    const answer = draft("user", null, "See file")
    answer.left.file = 2
    answer.left.image = 3
    answer.fileNames = ["a`](https://x.test)\n![p](y)<img src=z>.pdf", ""]
    const built = buildChat({ drafts: [answer] }, text)
    expect(built?.chat.messages[0].content).toBe(
      "See file\n\n[no image]\n\n[no file: `a](https://x.test)![p](y)<img src=z>.pdf`]"
    )
    expect(built?.placeholders).toMatchObject({ file: 2, image: 3 })
  })

  describe("an answer with thinking and no text", () => {
    const thought = (parent: number, thinking: string): Draft => ({
      ...newDraft("assistant", parent),
      thinking: [thinking]
    })
    const shown = (drafts: Draft[]) =>
      buildChat({ drafts }, text)?.chat.messages.map(
        ({ content, thinking, parent }) => [content, thinking, parent]
      )

    it("passes its thinking to every answer below it", () => {
      expect(
        shown([
          draft("user", null, "q"),
          thought(0, "Plan"),
          thought(1, "Check"),
          draft("assistant", 2, "one"),
          { ...draft("assistant", 1, "two"), thinking: ["Again"] }
        ])
      ).toEqual([
        ["q", undefined, null],
        ["one", "Plan\n\nCheck", 0],
        ["two", "Plan\n\nAgain", 0]
      ])
    })

    it("stays when it was stopped, or answered by the user", () => {
      expect(shown([draft("user", null, "q"), thought(0, "Plan")])).toEqual([
        ["q", undefined, null],
        ["", "Plan", 0]
      ])
      expect(
        shown([
          draft("user", null, "q"),
          thought(0, "Plan"),
          draft("user", 1, "go on")
        ])
      ).toEqual([
        ["q", undefined, null],
        ["", "Plan", 0],
        ["go on", undefined, 1]
      ])
    })
  })

  it("returns nothing for a chat with no words in it", () => {
    expect(buildChat({ drafts: [] }, text)).toBeNull()
    expect(buildChat({ drafts: [draft("user", null, " \n")] }, text)).toBeNull()
  })
})
