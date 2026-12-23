import {
  type ChatImportText,
  type ImportedChat,
  type ImportedMessage,
  PLACEHOLDER_KINDS,
  type PlaceholderKind
} from "./types"

export type PlaceholderCounts = Record<PlaceholderKind, number>

export const noPlaceholders = (): PlaceholderCounts => ({
  image: 0,
  file: 0,
  tool: 0,
  gpt: 0,
  other: 0
})

/** A message of the export, before empty ones are dropped. */
export interface Draft {
  role: "user" | "assistant"
  parent: number | null
  texts: string[]
  thinking: string[]
  fileNames: string[]
  left: PlaceholderCounts
  model?: string
  time?: number
}

export const newDraft = (
  role: Draft["role"],
  parent: number | null
): Draft => ({
  role,
  parent,
  texts: [],
  thinking: [],
  fileNames: [],
  left: noPlaceholders()
})

export interface SourceNode {
  parent?: string
  children: string[]
  time?: number
}

export interface OrderedNode {
  key: string
  parent: string | null
  onlyChild: boolean
}

/**
 * Put a message tree in an order where every parent comes before its children.
 *
 * `parent` is the authority: ChatGPT stopped writing `children` in 2026, and
 * `children` only fills in for a node with no usable parent. A missing parent
 * makes the node a root, and a loop is cut at its first node, so no message is
 * lost and the walk always ends. Siblings go oldest first; one without a date
 * keeps the place the file gave it.
 */
export const orderTree = (nodes: Map<string, SourceNode>): OrderedNode[] => {
  const listedBy = new Map<string, string>()
  const place = new Map<string, number>()
  for (const [key, node] of nodes)
    node.children.forEach((child, index) => {
      if (listedBy.has(child)) return
      listedBy.set(child, key)
      place.set(child, index)
    })

  const roots: string[] = []
  const childrenOf = new Map<string, string[]>()
  for (const [key, node] of nodes) {
    const parent = [node.parent, listedBy.get(key)].find(
      (candidate) =>
        candidate !== undefined && candidate !== key && nodes.has(candidate)
    )
    if (parent === undefined) roots.push(key)
    else {
      const siblings = childrenOf.get(parent)
      if (siblings) siblings.push(key)
      else childrenOf.set(parent, [key])
    }
  }

  const oldestFirst = (keys: string[]): string[] => {
    let last = 0
    return keys
      .map((key, index) => ({ key, place: place.get(key) ?? index }))
      .sort((a, b) => a.place - b.place)
      .map(({ key }) => ({ key, time: (last = nodes.get(key)?.time ?? last) }))
      .sort((a, b) => a.time - b.time)
      .map(({ key }) => key)
  }

  const ordered: OrderedNode[] = []
  const visited = new Set<string>()
  const walk = (starts: string[]): void => {
    const stack = oldestFirst(starts)
      .map((key): OrderedNode => ({
        key,
        parent: null,
        onlyChild: starts.length === 1
      }))
      .reverse()
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (visited.has(node.key)) continue
      visited.add(node.key)
      ordered.push(node)
      const children = oldestFirst(childrenOf.get(node.key) ?? [])
      for (const key of children.reverse())
        stack.push({ key, parent: node.key, onlyChild: children.length === 1 })
    }
  }
  walk(roots)
  for (const key of nodes.keys()) if (!visited.has(key)) walk([key])
  return ordered
}

const EARLIEST = Date.UTC(2000, 0, 1)
const DAY_MS = 86_400_000

/** Exports write seconds, milliseconds, nanoseconds or ISO text. */
export const toMillis = (value: unknown): number | undefined => {
  const number =
    typeof value === "string" && value.trim() ? Number(value) : value
  let time: number
  if (typeof number === "number" && Number.isFinite(number)) {
    time = number
    if (time < 1e11) time *= 1000
    else if (time >= 1e17) time /= 1e6
    else if (time >= 1e14) time /= 1000
  } else if (typeof value === "string") time = Date.parse(value)
  else return undefined
  time = Math.round(time)
  return time >= EARLIEST && time <= Date.now() + DAY_MS ? time : undefined
}

const MAX_TITLE_CHARS = 100
const MAX_LISTED_NAMES = 20

/**
 * A file name goes into message text, which is rendered as Markdown. A code
 * span keeps it from becoming a link, an image or HTML.
 */
const safeName = (name: string): string => {
  const plain = name
    .slice(0, 400)
    .replace(/[`\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
  return plain ? `\`${plain}\`` : ""
}

const placeholderLines = (draft: Draft, text: ChatImportText): string[] =>
  PLACEHOLDER_KINDS.flatMap((kind) => {
    if (draft.left[kind] === 0) return []
    if (kind !== "file") return [text.placeholder(kind)]
    const names = [...new Set(draft.fileNames.map(safeName))].filter(Boolean)
    if (names.length === 0) return [text.placeholder(kind)]
    return names
      .slice(0, MAX_LISTED_NAMES)
      .map((name) => text.placeholder(kind, name))
  })

const plainTitle = (value: string): string =>
  value
    .slice(0, 1000)
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, MAX_TITLE_CHARS)
    .trim()

/** The end of the open branch, or of the newest one when the file names none. */
const openLeaf = (
  messages: ImportedMessage[],
  open?: number | null
): number => {
  const newestChild = new Map<number, number>()
  messages.forEach(({ parent }, index) => {
    if (parent !== null) newestChild.set(parent, index)
  })
  if (open === undefined || open === null) {
    let newest = messages.length - 1
    messages.forEach(({ timestamp }, index) => {
      if (!newestChild.has(index) && timestamp > messages[newest].timestamp)
        newest = index
    })
    return newest
  }
  let leaf = open
  for (let next = newestChild.get(leaf); next !== undefined;) {
    leaf = next
    next = newestChild.get(leaf)
  }
  return leaf
}

export interface ChatParts {
  drafts: Draft[]
  /** The message the source app had open, when the file says. */
  openDraft?: number | null
  title?: string
  createdAt?: number
  updatedAt?: number
}

export interface BuiltChat {
  chat: Omit<ImportedChat, "id">
  placeholders: PlaceholderCounts
}

/**
 * Turn drafts into the messages to store, or `null` when nothing is left.
 *
 * A message with no text and no note is dropped and its replies move up to the
 * message above it. What it was thinking goes to the answers below it, or it
 * stays as an answer of thinking alone when no answer follows. Dates must rise
 * from parent to child and from one sibling to the next, because the app orders
 * branches by them; a date that does not is moved by the few milliseconds it
 * needs.
 */
export const buildChat = (
  { drafts, openDraft, ...info }: ChatParts,
  text: ChatImportText
): BuiltChat | null => {
  const placeholders = noPlaceholders()
  const kept: number[] = []
  const position = new Map<number, number | null>()
  const contents: string[] = []
  const joined = (parts: string[]): string =>
    parts
      .map((part) => part.trim())
      .filter(Boolean)
      .join("\n\n")
  const thinkings = drafts.map(({ thinking }) => joined(thinking))
  const replies = drafts.map((): number[] => [])
  drafts.forEach(({ parent }, index) => {
    if (parent !== null) replies[parent].push(index)
  })
  drafts.forEach((draft, index) => {
    const above = draft.parent === null ? null : position.get(draft.parent)
    const content = joined([...draft.texts, ...placeholderLines(draft, text)])
    const answers = replies[index]
    const passesThinkingOn =
      answers.length > 0 &&
      answers.every((reply) => drafts[reply].role === "assistant")
    if (!content && (!thinkings[index] || passesThinkingOn)) {
      for (const reply of answers)
        thinkings[reply] = joined([thinkings[index], thinkings[reply]])
      position.set(index, above ?? null)
      return
    }
    for (const kind of PLACEHOLDER_KINDS) placeholders[kind] += draft.left[kind]
    position.set(index, kept.length)
    kept.push(index)
    contents.push(content)
  })
  if (kept.length === 0) return null

  const times = kept.flatMap((index) => drafts[index].time ?? [])
  const createdAt =
    info.createdAt ??
    (times.length > 0
      ? times.reduce((oldest, time) => Math.min(oldest, time))
      : Date.now())
  const messages: ImportedMessage[] = []
  const newestChild = new Map<number | null, number>()
  kept.forEach((index, slot) => {
    const draft = drafts[index]
    const parent =
      draft.parent === null ? null : (position.get(draft.parent) ?? null)
    const timestamp = Math.max(
      draft.time ?? createdAt,
      parent === null ? 0 : messages[parent].timestamp + 1,
      (newestChild.get(parent) ?? 0) + 1
    )
    newestChild.set(parent, timestamp)
    const thinking = thinkings[index]
    messages.push({
      role: draft.role,
      content: contents[slot],
      ...(thinking ? { thinking } : {}),
      ...(draft.model ? { model: draft.model.slice(0, 200) } : {}),
      timestamp,
      parent
    })
  })

  const firstQuestion = messages.find(({ role }) => role === "user")?.content
  return {
    chat: {
      title:
        plainTitle(info.title ?? "") ||
        plainTitle(firstQuestion ?? "") ||
        text.untitled,
      createdAt,
      updatedAt: Math.max(
        createdAt,
        info.updatedAt ?? messages.reduce((n, m) => Math.max(n, m.timestamp), 0)
      ),
      messages,
      leaf: openLeaf(
        messages,
        openDraft == null ? undefined : position.get(openDraft)
      )
    },
    placeholders
  }
}
