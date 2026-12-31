import type { ModelsPrimePromptRequest } from "@ollama-client/contracts/model-rpc"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  resetModelPreferences,
  seedModelPreferences
} from "@/test/model-preferences-fake"
import type { ChatMessage } from "@/types"

/**
 * A local model reuses its reading of a prompt up to the first byte that
 * differs, so a change that rewrites something already sent makes every answer
 * wait for the whole chat to be read again, with nothing else going wrong.
 * These tests compare what is put on the wire, through the real provider.
 *
 * Two more things may change the start by design and are not covered here: the
 * date in the web search instructions, once a day, and browser-data tools,
 * which are offered only to a message that asks for them.
 */

const { mocks } = vi.hoisted(() => ({
  mocks: {
    rows: new Map<number, object>(),
    files: [] as object[],
    tools: [] as object[],
    mode: "native",
    provider: undefined as unknown,
    tab: undefined as { title: string; url: string } | undefined
  }
}))

vi.mock(
  "@/lib/repositories/model-preferences",
  () => import("@/test/model-preferences-fake")
)
vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoSyncStorage: { get: vi.fn(), set: vi.fn() },
  getPlasmoStoredValue: vi.fn().mockResolvedValue(undefined),
  setPlasmoStoredValue: vi.fn().mockResolvedValue(undefined)
}))
vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: { getProviderForModel: async () => mocks.provider }
}))
vi.mock("@/background/lib/resolve-model-tools", () => ({
  resolveModelCapabilities: async () => ({
    capabilities: {},
    states: {},
    probed: null
  }),
  resolveModelTools: async () =>
    mocks.tools.length ? { tools: mocks.tools, mode: mocks.mode } : undefined
}))
vi.mock("@/background/lib/active-tab-context", () => ({
  resolveActiveTabContext: async () => mocks.tab
}))
vi.mock("@/lib/repositories/tool-loop-runs", () => ({
  getToolLoopRun: vi.fn().mockResolvedValue(null),
  makeToolLoopRunWriter: () => vi.fn(),
  deleteToolLoopRun: vi.fn().mockResolvedValue(undefined)
}))
vi.mock("@/lib/repositories/chat-history", () => ({
  getSession: async () => ({ systemPrompt: "Answer in one line." }),
  getDisabledConnectorIds: async () => [],
  getMessagesByIds: async (ids: number[]) =>
    ids.flatMap((id) => mocks.rows.get(id) ?? []),
  getFileMetadataByMessageIds: async () => mocks.files,
  getAttachedFileIds: async () => []
}))
const policy = {
  memoryEnabled: false,
  ragEnabled: true,
  groundedOnlyMode: false,
  fileIds: [] as string[],
  sessionId: "chat-1"
}
/** Nothing here may be embedded: the provider for that can be a remote one. */
const embed = vi.hoisted(() => vi.fn(async () => ({ error: "not expected" })))
vi.mock("@/application/embeddings/embedding-service", async (original) => ({
  ...(await original<object>()),
  generateEmbedding: embed,
  generateEmbeddingsBatch: embed
}))
vi.mock("@/application/context/retrieval-policy", async (original) => ({
  ...(await original<object>()),
  resolveRetrievalPolicy: async () => policy,
  currentRetrievalPolicy: async () => policy
}))

import { buildRagContext } from "@/application/context/build-context"
import {
  primeChatPrompt,
  stopPriming
} from "@/background/lib/prime-chat-prompt"
import { resetSentContextForTests } from "@/background/lib/sent-context"
import { resetTabNotesForTests } from "@/background/lib/turn-tab-notes"
import { OllamaProvider } from "@/lib/providers/ollama"
import { ProviderId, ProviderType } from "@/lib/providers/types"
import { handleChatWithModel } from "../handle-chat-with-model"
import { createMockIsPortClosed, createMockPort } from "./test-utils"

interface Wire {
  model: string
  think?: unknown
  tools?: unknown
  messages: { role: string; content: string }[]
  options: Record<string, unknown>
}

const END = "\u0000"
/** What the model reads, in order. The last message is left open. */
const reading = ({ model, think, tools, messages }: Wire): string =>
  JSON.stringify({ model, think, tools }) +
  messages.map(({ role, content }) => `${END}${role}\n${content}`).join("")

const page = {
  documents: [{ id: "7", title: "Fox", content: "The fox is red." }],
  text: "Title: Fox\nContent:\nThe fox is red.",
  maxTabContextChars: 10_000,
  maxRagContextChars: 10_000
}
const tool = (name: string) => ({
  name,
  description: name,
  parameters: { type: "object" as const, properties: {} }
})

let chats: Wire[]
let ollama: OllamaProvider

const save = (id: number, role: "user" | "assistant", content: string) => {
  const row: ChatMessage = { id, role, content, done: true }
  mocks.rows.set(id, { ...row, thinking: "hidden", timestamp: id })
  return row
}

/** Ask the way a durable turn does: only the current question carries sources. */
const ask = async (
  messages: ChatMessage[],
  withPage: boolean | typeof page = false,
  model = "llama3"
) => {
  const shown = withPage === true ? page : withPage
  const question = messages.at(-1) as ChatMessage
  const content = shown
    ? (
        await buildRagContext({
          rawInput: question.content,
          files: [],
          messages: messages.slice(0, -1),
          hasTabContext: true,
          contextText: shown.text,
          tabDocuments: shown.documents,
          groundedOnlyMode: false,
          memoryEnabled: false,
          maxTabContextChars: page.maxTabContextChars,
          maxRagContextChars: page.maxRagContextChars,
          selectedModel: "llama3",
          selectedModelRef: null,
          retrievalPolicy: policy
        })
      ).contentWithRAG
    : question.content
  chats = []
  await handleChatWithModel(
    {
      type: "CHAT_WITH_MODEL",
      payload: {
        model,
        messages: [...messages.slice(0, -1), { ...question, content }],
        userText: question.content,
        sessionId: "chat-1",
        requestId: `r-${question.id}`,
        clientContextPrepared: true,
        browserTabId: 9
      }
    },
    createMockPort("chat"),
    createMockIsPortClosed(false)
  )
  expect(chats).toHaveLength(1)
  return chats[0]
}

const readAhead = async (
  messageIds: number[],
  extra: Partial<ModelsPrimePromptRequest> = {}
) => {
  chats = []
  const result = await primeChatPrompt(
    {
      modelId: "llama3",
      sessionId: "chat-1",
      messageIds,
      groundedOnlyMode: false,
      ...extra
    },
    new AbortController().signal
  )
  return { result, wire: chats[0] as Wire | undefined, wires: [...chats] }
}

beforeEach(() => {
  stopPriming()
  resetTabNotesForTests()
  resetSentContextForTests()
  resetModelPreferences()
  mocks.rows.clear()
  policy.fileIds = []
  embed.mockClear()
  mocks.files = []
  mocks.mode = "native"
  mocks.tools = [tool("current_tab"), tool("web_search")]
  mocks.tab = { title: "First", url: "https://a.test/" }
  ollama = new OllamaProvider({
    id: ProviderId.OLLAMA,
    type: ProviderType.OLLAMA,
    name: "Ollama",
    baseUrl: "http://localhost:11434",
    enabled: true
  })
  mocks.provider = ollama
  chats = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith("/api/chat")) return new Response("{}")
      chats.push(JSON.parse(String(init?.body)))
      return new Response(
        `${JSON.stringify({ message: { content: "ok" }, done: true })}\n`
      )
    })
  )
})

describe("a follow-up", () => {
  const conversation = () => [
    save(1, "user", "What is this?"),
    save(2, "assistant", "A page."),
    save(3, "user", "And this?"),
    save(4, "assistant", "Another."),
    save(5, "user", "Thanks. More?")
  ]

  it.each(["native", "native-user-results", "non-native"])(
    "starts with every byte of the turn before it (%s tools)",
    async (mode) => {
      mocks.mode = mode
      const messages = conversation()
      let previous = reading(await ask(messages.slice(0, 1)))
      for (const [title, length] of [
        ["Second", 3],
        ["Third", 5]
      ] as const) {
        mocks.tab = { title, url: "https://b.test/" }
        const next = reading(await ask(messages.slice(0, length)))
        expect(next.startsWith(previous + END)).toBe(true)
        previous = next
      }
    }
  )

  describe("about the same page", () => {
    /** Longer than what pointing back to it costs. */
    const content = "The fox is red and sleeps in the hollow oak. ".repeat(15)
    const pageOf = (id: string, text = content) => ({
      ...page,
      documents: [{ id, title: id, content: text }],
      text
    })
    const fox = pageOf("Fox")

    it.each(["native", "non-native"])(
      "leaves the page where the model read it (%s tools)",
      async (mode) => {
        mocks.mode = mode
        const messages = conversation()
        let previous = reading(await ask(messages.slice(0, 1), fox))
        for (const length of [3, 5]) {
          const next = reading(await ask(messages.slice(0, length), fox))
          expect(next.startsWith(previous + END)).toBe(true)
          expect(next.split(content.trim())).toHaveLength(2)
          previous = next
        }
      }
    )

    it("survives a worker restart, and is not in the chat's messages", async () => {
      const messages = conversation()
      const before = reading(await ask(messages.slice(0, 1), fox))
      const next = await ask(messages.slice(0, 3), fox)
      expect(reading(next).startsWith(before + END)).toBe(true)
      expect(messages[0].content).toBe("What is this?")
    })

    it("sends a page that changed since in full, and the old text not at all", async () => {
      const messages = conversation()
      await ask(messages.slice(0, 1), fox)
      const changed = pageOf("Fox", content.replaceAll("red", "blue"))
      const { messages: sent } = await ask(messages.slice(0, 3), changed)
      expect(sent.at(-1)?.content).toContain("blue")
      expect(JSON.stringify(sent)).not.toContain("The fox is red")
    })

    it("leaves out another page asked about in between", async () => {
      const messages = conversation()
      await ask(messages.slice(0, 1), fox)
      await ask(messages.slice(0, 3), pageOf("Owl", "Owls hoot. ".repeat(60)))
      const text = reading(await ask(messages, fox))
      expect(text).toContain("The fox is red")
      expect(text).not.toContain("Owls hoot")
    })

    it("never puts back a page the question no longer brings", async () => {
      const messages = conversation()
      await ask(messages.slice(0, 1), fox)
      expect(reading(await ask(messages.slice(0, 3)))).not.toContain("fox")
    })

    it("tells a cloud model nothing a local one was sent", async () => {
      const messages = conversation()
      await ask(messages.slice(0, 1), fox)
      const { messages: sent } = await ask(
        messages.slice(0, 3),
        fox,
        "gpt-oss:120b-cloud"
      )
      expect(sent[1].content).toBe("What is this?")
      expect(sent.at(-1)?.content).toContain("The fox is red")
    })

    it("is read ahead at the place the next question leaves it", async () => {
      const messages = conversation()
      await ask(messages.slice(0, 1), fox)
      const { wire } = await readAhead([1, 2], { page: fox })
      const early = reading(wire as Wire).slice(0, -1)
      const sent = reading(await ask(messages.slice(0, 3), fox))
      expect(sent.startsWith(early)).toBe(true)
      expect(sent.slice(early.length)).toMatch(/^And this\?/)
    })

    it("is not lost to an early reading that cannot know of it", async () => {
      await ask(conversation().slice(0, 1), fox)
      expect((await readAhead([1, 2])).result.primed).toBe(false)
    })
  })

  /** A page belongs to the question it was sent with, not to the chat. */
  it("reads again only from a question that carried a page", async () => {
    const messages = conversation()
    const kept = reading(await ask(messages.slice(0, 1)))
    const before = reading(await ask(messages.slice(0, 3), true))
    const after = reading(await ask(messages))
    expect(before.startsWith(kept + END)).toBe(true)
    expect(after.startsWith(kept + END)).toBe(true)
    expect(after.startsWith(before)).toBe(false)
  })
})

describe("asking about one page twice", () => {
  it("keeps the page's bytes for a reworded question", async () => {
    const first = reading(await ask([save(1, "user", "Who?")], true))
    const second = reading(
      await ask([save(1, "user", "Which colour is it?")], true)
    )
    const upToQuestion = first.slice(0, first.indexOf("Who?"))
    expect(upToQuestion).toContain("The fox is red.")
    expect(second.startsWith(upToQuestion)).toBe(true)
  })
})

describe("reading ahead", () => {
  /** The placeholder question is cut, as the model discards it. */
  const start = (wire: Wire | undefined, placeholder = "Q") => {
    const text = reading(wire as Wire)
    expect(text.endsWith(placeholder)).toBe(true)
    return text.slice(0, text.length - placeholder.length)
  }

  it.each(["native", "non-native"])(
    "sends what a first message starts with (%s tools)",
    async (mode) => {
      mocks.mode = mode
      const { result, wire } = await readAhead([])
      expect(result.primed).toBe(true)
      expect(start(wire)).toContain("Answer in one line.")
      const sent = reading(await ask([save(1, "user", "Hello")]))
      expect(sent.startsWith(start(wire))).toBe(true)
      expect(sent.slice(start(wire).length)).toMatch(/^Hello/)
    }
  )

  it("sends what a follow-up starts with, tab lines included", async () => {
    const first = save(1, "user", "What is this?")
    await ask([first])
    const answer = save(2, "assistant", "A page.")
    const { wire } = await readAhead([1, 2])
    mocks.tab = { title: "Second", url: "https://b.test/" }
    const sent = reading(await ask([first, answer, save(3, "user", "And?")]))
    expect(start(wire)).toContain('"First"')
    expect(sent.startsWith(start(wire))).toBe(true)
    expect(sent.slice(start(wire).length)).toMatch(/^And\?/)
  })

  it("includes a short page, up to the question", async () => {
    const { wire } = await readAhead([], { page })
    const sent = reading(await ask([save(1, "user", "Which colour?")], true))
    expect(start(wire)).toContain("The fox is red.")
    expect(sent.startsWith(start(wire))).toBe(true)
    expect(sent.slice(start(wire).length)).toMatch(/^Which colour\?/)
  })

  /** Ollama saves a place to resume only where two prompts part. */
  it("reads twice, parting exactly where the question will start", async () => {
    const { wires } = await readAhead([], { page })
    expect(wires).toHaveLength(2)
    expect(start(wires[1], "Z")).toBe(start(wires[0], "Q"))
    expect(wires[1].options).toEqual(wires[0].options)
  })

  it("reads once after a question that got no answer", async () => {
    save(1, "user", "Hello?")
    const { wires } = await readAhead([1], { page })
    expect(wires).toHaveLength(1)
    expect(wires[0].messages.at(-1)?.content).toBe("Hello?")
  })

  it("leaves out a page whose passages depend on the question", async () => {
    const content = "The fox is red. ".repeat(600)
    const { wire } = await readAhead([], {
      page: { ...page, documents: [{ ...page.documents[0], content }] }
    })
    expect(reading(wire as Wire)).not.toContain("fox")
  })

  it.each(["maxRagContextChars", "maxTabContextChars"])(
    "never searches a short page that does not fit %s",
    async (limit) => {
      const content = "The fox is red. ".repeat(60)
      const { result, wire } = await readAhead([], {
        page: {
          ...page,
          documents: [{ ...page.documents[0], content }],
          text: content,
          [limit]: 300
        }
      })
      expect(result.primed).toBe(true)
      expect(reading(wire as Wire)).not.toContain("fox")
      expect(embed).not.toHaveBeenCalled()
    }
  )

  it("leaves out a page when files of the chat would be searched too", async () => {
    policy.fileIds = ["file-1"]
    const { wire } = await readAhead([], { page })
    expect(reading(wire as Wire)).not.toContain("fox")
    expect(embed).not.toHaveBeenCalled()
  })

  it("stops before a message with a picture", async () => {
    save(1, "user", "Before")
    save(2, "assistant", "Sure")
    save(3, "user", "Look")
    mocks.files = [{ messageId: 3, fileType: "image/png" }]
    const { wire } = await readAhead([1, 2, 3], { page })
    expect(wire?.messages.map((message) => message.content)).toEqual([
      expect.any(String),
      "Before",
      "Sure",
      "Q"
    ])
  })

  it("asks for one token, with the options that keep the model loaded", async () => {
    const { wire } = await readAhead([])
    const { num_predict, ...options } = wire?.options ?? {}
    expect(num_predict).toBe(1)
    const sent = await ask([save(1, "user", "Hello")])
    expect(sent.options).toEqual(options)
  })

  it("reads the same start once, and again after a real request", async () => {
    expect((await readAhead([])).wire).toBeDefined()
    expect((await readAhead([])).wire).toBeUndefined()
    await ask([save(1, "user", "Hello")])
    expect((await readAhead([])).wire).toBeDefined()
  })

  it.each([
    ["a cloud model", "http://localhost:11434", "gpt-oss:120b-cloud"],
    ["a server on another computer", "http://192.168.1.20:11434", "llama3"]
  ])("never sends anything early to %s", async (_who, baseUrl, modelId) => {
    ollama.config = { ...ollama.config, baseUrl }
    const { result, wire } = await readAhead([], { modelId })
    expect(result.primed).toBe(false)
    expect(wire).toBeUndefined()
  })

  it("never uses a provider that cannot load models, such as a local proxy", async () => {
    const streamChat = vi.fn()
    mocks.provider = {
      id: "proxy",
      config: { ...ollama.config, id: "proxy", type: "openai" },
      capabilities: {},
      streamChat
    }
    expect((await readAhead([])).result.primed).toBe(false)
    expect(streamChat).not.toHaveBeenCalled()
  })

  it("does not read for a model unloaded after every answer", async () => {
    seedModelPreferences("config", { llama3: { keep_alive: "0" } })
    expect((await readAhead([])).wire).toBeUndefined()
  })

  it("never reads while another chat is being answered", async () => {
    let finish = () => {}
    vi.spyOn(ollama, "streamChat").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(undefined as never)
        })
    )
    const other = save(1, "user", "Hello")
    const answer = handleChatWithModel(
      {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3",
          messages: [other],
          sessionId: "chat-2",
          requestId: "r-other",
          clientContextPrepared: true
        }
      },
      createMockPort("chat"),
      createMockIsPortClosed(false)
    )
    expect((await readAhead([])).wire).toBeUndefined()
    await vi.waitFor(() => expect(ollama.streamChat).toHaveBeenCalled())
    expect((await readAhead([])).wire).toBeUndefined()

    finish()
    await answer
    expect((await readAhead([])).wire).toBeDefined()
  })

  it("gives way at once when the message is sent", async () => {
    let signal: AbortSignal | undefined
    vi.spyOn(ollama, "streamChat").mockImplementationOnce(
      (_request, _onChunk, given) =>
        new Promise((_resolve, reject) => {
          signal = given
          given?.addEventListener("abort", () => reject(given.reason))
        })
    )
    const early = readAhead([])
    await vi.waitFor(() => expect(signal).toBeDefined())
    await ask([save(1, "user", "Hello")])
    expect(signal?.aborted).toBe(true)
    expect((await early).result.primed).toBe(false)
  })
})
