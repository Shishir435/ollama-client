import { readFileSync } from "node:fs"
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from "node:http"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"
import { expect, type Page } from "@playwright/test"
import { waitForProviderDefaults } from "./extension"

export interface ChatBody {
  messages?: { role?: string; content?: string; images?: string[] }[]
  tools?: { function?: { name?: string } }[]
  options?: { num_predict?: number }
}

export interface FakeChatServer {
  origin: string
  /** Every `/api/chat` request body the extension sent, in order. */
  chats: ChatBody[]
  /**
   * Requests for a single token, kept out of `chats`: the model reads the start
   * of the next prompt while the user types, and nothing was sent yet.
   */
  earlyReads: ChatBody[]
  /** The `Origin` header of each of those requests. */
  chatOrigins: (string | undefined)[]
  close: () => Promise<void>
}

const PDF_DIR = resolve(__dirname, "pdf")

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString()
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`

/**
 * A local origin that is both an Ollama-shaped chat provider and a small web
 * site: `/api/*` answers the model, `/files/<name>.pdf` serves the committed PDF
 * fixtures, and anything else serves `pages[path]`. The scripted model replies
 * with a fixed sentence, so a test asserts on what the extension *sent*.
 */
export const startFakeChatServer = async ({
  model,
  reply = "Noted.",
  capabilities = ["completion"],
  contextLength,
  pages = {},
  onChat,
  wordDelayMs = 0
}: {
  model: string
  capabilities?: string[]
  /** The window the model reports; without it the extension uses its default. */
  contextLength?: number
  reply?: string | ((chat: ChatBody) => string)
  pages?: Record<string, string>
  /** Answers a chat request itself when it returns true, to fail or to stay open. */
  onChat?: (chat: ChatBody, response: ServerResponse) => boolean
  /** Write the reply one word at a time, for tests that act while it streams. */
  wordDelayMs?: number | ((chat: ChatBody) => number)
}): Promise<FakeChatServer> => {
  const chats: ChatBody[] = []
  const earlyReads: ChatBody[] = []
  const chatOrigins: (string | undefined)[] = []
  const server: Server = createServer(async (request, response) => {
    const body = await readBody(request)
    const path = (request.url ?? "/").split("?")[0]
    if (path.startsWith("/api/")) {
      response.setHeader("Content-Type", "application/json")
      if (path === "/api/tags") {
        response.end(
          JSON.stringify({
            models: [{ name: model, model, details: { family: "x" } }]
          })
        )
      } else if (path === "/api/show") {
        response.end(
          JSON.stringify({
            capabilities,
            ...(contextLength && {
              details: { family: "x" },
              model_info: { "x.context_length": contextLength }
            })
          })
        )
      } else if (path === "/api/chat") {
        const chat = JSON.parse(body) as ChatBody
        if (chat.options?.num_predict === 1) {
          earlyReads.push(chat)
          response.end(
            line({
              model,
              message: { role: "assistant", content: "" },
              done: true
            })
          )
          return
        }
        chats.push(chat)
        chatOrigins.push(request.headers.origin)
        if (onChat?.(chat, response)) return
        const content = typeof reply === "string" ? reply : reply(chat)
        const chunk = (content: string, done: boolean) =>
          line({ model, message: { role: "assistant", content }, done })
        const delayMs =
          typeof wordDelayMs === "number" ? wordDelayMs : wordDelayMs(chat)
        for (const part of delayMs ? content.split(/(?<= )/) : [content]) {
          if (response.destroyed) return
          response.write(chunk(part, false))
          if (delayMs) await new Promise((next) => setTimeout(next, delayMs))
        }
        response.end(chunk("", true))
      } else {
        response.end("{}")
      }
      return
    }
    const pdf = /^\/files\/([\w-]+\.pdf)$/.exec(path)
    if (pdf) {
      response.setHeader("Content-Type", "application/pdf")
      response.end(readFileSync(resolve(PDF_DIR, pdf[1])))
      return
    }
    const page = pages[path]
    response.statusCode = page === undefined ? 404 : 200
    response.setHeader("Content-Type", "text/html")
    response.end(page ?? "<!doctype html><title>Not found</title>")
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    chats,
    earlyReads,
    chatOrigins,
    close: async () => {
      /** The extension keeps provider connections alive, and `close` waits for them. */
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
  }
}

/** Seed an established profile before mounting the chat UI or its onboarding migration. */
export const openConfiguredPanel = async (
  panel: Page,
  extensionId: string,
  {
    origin,
    model,
    local = {},
    defaultPageWaits = false
  }: {
    origin: string
    model: string
    local?: Record<string, unknown>
    /** Reads pages with the waits a user has, for the test that covers them. */
    defaultPageWaits?: boolean
  }
): Promise<void> => {
  await panel.goto(`chrome-extension://${extensionId}/manifest.json`)
  await waitForProviderDefaults(panel)
  await panel.evaluate(
    async ({ origin, model, local, defaultPageWaits }) => {
      /**
       * Every page read watches for late content for two seconds, which the
       * static pages in these tests never have.
       */
      if (!defaultPageWaits)
        await chrome.storage.sync.set({
          "content-extraction-config": JSON.stringify({
            mutationObserverTimeout: 50
          })
        })
      await chrome.storage.local.set({
        ...Object.fromEntries(
          Object.entries(local).map(([key, value]) => [
            key,
            JSON.stringify(value)
          ])
        ),
        "onboarding-state-v2": JSON.stringify({
          version: 2,
          stage: "complete"
        }),
        "embeddings-bundled-notice-dismissed": JSON.stringify(true)
      })
      /**
       * The app's own lock. First-run setup reads and writes the providers under
       * it, and could put the default address back over this one.
       */
      await navigator.locks.request(
        "ollama-client:provider-persistence",
        async () => {
          await chrome.storage.sync.set({
            llm_providers_config_v1: JSON.stringify([
              {
                id: "ollama",
                type: "ollama",
                name: "Fixture Ollama",
                enabled: true,
                baseUrl: origin
              }
            ]),
            "provider-selected-model-ref": JSON.stringify({
              providerId: "ollama",
              modelId: model
            })
          })
        }
      )
    },
    { origin, model, local, defaultPageWaits }
  )
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
}

/** The text of the user message in the most recent chat request. */
export const lastUserContent = (chats: ChatBody[]): string =>
  [...(chats.at(-1)?.messages ?? [])]
    .reverse()
    .find((message) => message.role === "user")?.content ?? ""

/** Everything the model was shown in the most recent chat request. */
export const lastPromptText = (chats: ChatBody[]): string =>
  (chats.at(-1)?.messages ?? [])
    .map((message) => message.content ?? "")
    .join("\n")

/** Resolves once `send` has made the extension ask the model, and it answered. */
export const answered = async (
  panel: Page,
  server: FakeChatServer,
  send: () => Promise<void>
): Promise<void> => {
  const sent = server.chats.length
  await send()
  await expect
    .poll(() => server.chats.length, { timeout: 30_000, intervals: [50, 100] })
    .toBe(sent + 1)
  await expect(
    panel.getByRole("button", { name: "Stop generation" })
  ).toHaveCount(0)
}

/** Ticks or unticks a tab under More, as a user does. */
export const toggleTab = async (panel: Page, title: string): Promise<void> => {
  await panel.getByRole("button", { name: /^More(: \d| options:)/ }).click()
  const row = panel.getByRole("button", { name: title, exact: true })
  const ticked = (await row.getAttribute("aria-pressed")) === "true"
  await row.click()
  if (!ticked)
    await expect(panel.getByText("1/1 selected tabs ready")).toBeVisible({
      timeout: 30_000
    })
  await panel.keyboard.press("Escape")
}

/** Sends a question from the composer and waits for its answer. */
export const ask = async (
  panel: Page,
  server: FakeChatServer,
  question: string
): Promise<void> => {
  const composer = panel.locator("#chat-input-textarea")
  await answered(panel, server, async () => {
    await composer.fill(question)
    /** Off while an attached file or a chosen tab is still being read. */
    await expect(
      panel.getByRole("button", { name: "Send message" })
    ).toBeEnabled({ timeout: 30_000 })
    await composer.press("Enter")
  })
  expect(lastUserContent(server.chats)).toContain(question)
}
