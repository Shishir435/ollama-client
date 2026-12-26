import type { Locator, Page } from "@playwright/test"
import {
  type ExtensionSession,
  expect,
  test,
  waitForProviderDefaults
} from "../../fixtures/extension"
import {
  lastPromptText,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/**
 * The chat in a full browser tab, beside the side panel.
 *
 * `sidepanel.html` opened as a page stands in for the side panel, as in the
 * other specs; only the address with `?view=tab` counts as the chat tab.
 */

const MODEL = "fixture-tab"
const WORDS = Array.from({ length: 60 }, (_, index) => `word${index + 1}`)
const LONG_REPLY = `${WORDS.join(" ")}.`
const SHORT_REPLY = `${WORDS.slice(0, 10).join(" ")}.`

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`

const PAGES = {
  "/first": page("First page", "The first page counts herons."),
  "/second": page(
    "Second page",
    "The second page counts pelicans, forty strong."
  )
}

const composer = (chat: Page) => chat.locator("#chat-input-textarea")
const answers = (chat: Page): Locator =>
  chat.locator('[data-message-body="assistant"]')
const questions = (chat: Page): Locator =>
  chat.locator('[data-message-body="user"]')
const stopButton = (chat: Page) =>
  chat.getByRole("button", { name: "Stop generation" })

const ask = async (chat: Page, text: string) => {
  await composer(chat).fill(text)
  await composer(chat).press("Enter")
}

const openInTab = (panel: Page) =>
  panel.getByRole("button", { name: "Open in tab", exact: true }).click()

const chatTabs = (extension: ExtensionSession) =>
  extension.context
    .pages()
    .filter((candidate) => candidate.url().includes("sidepanel.html?view=tab"))

const openChatTab = async (extension: ExtensionSession, panel: Page) => {
  const opened = extension.context.waitForEvent("page")
  await openInTab(panel)
  const tab = await opened
  await expect(composer(tab)).toBeVisible()
  return tab
}

const isActive = (chat: Page) =>
  chat.evaluate(async () => (await chrome.tabs.getCurrent())?.active)

test("@critical opens the current chat in one tab, and reuses that tab", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    reply: (chat) =>
      `Reply to ${chat.messages?.at(-1)?.content?.includes("second") ? "two" : "one"}.`
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await ask(panel, "a first question")
    await expect(answers(panel)).toHaveText(/Reply to one/)

    const tab = await openChatTab(extension, panel)
    await expect(questions(tab)).toHaveText(/a first question/)
    await expect(answers(tab)).toHaveText(/Reply to one/)
    await expect(
      tab.getByRole("button", { name: "Open in tab", exact: true })
    ).toHaveCount(0)
    const firstAddress = tab.url()

    await tab.evaluate(() => {
      Object.assign(window, { neverReloaded: true })
    })
    await panel.bringToFront()
    await panel
      .getByRole("button", { name: "New chat", exact: true })
      .first()
      .click()
    await expect(answers(panel)).toHaveCount(0)
    await ask(panel, "a second question")
    await expect(answers(panel)).toHaveText(/Reply to two/)
    await openInTab(panel)

    await expect(questions(tab)).toHaveText(/a second question/)
    await expect(answers(tab)).toHaveText(/Reply to two/)
    await expect.poll(() => isActive(tab)).toBe(true)
    expect(chatTabs(extension)).toHaveLength(1)
    expect(tab.url()).not.toBe(firstAddress)
    expect(await tab.evaluate(() => "neverReloaded" in window)).toBe(true)

    await tab.reload()
    await expect(questions(tab)).toHaveText(/a second question/)

    /** The browser's own menu cannot be clicked here; its event can be sent. */
    await panel.bringToFront()
    const [worker] = extension.context.serviceWorkers()
    await worker.evaluate(async () => {
      await chrome.contextMenus.update("open-chat-in-tab", {
        contexts: ["action"]
      })
      ;(
        chrome.contextMenus.onClicked as unknown as {
          dispatch: (info: { menuItemId: string }) => void
        }
      ).dispatch({ menuItemId: "open-chat-in-tab" })
    })
    await expect.poll(() => isActive(tab)).toBe(true)
    expect(chatTabs(extension)).toHaveLength(1)
    await expect(questions(tab)).toHaveText(/a second question/)
  } finally {
    await server.close()
  }
})

test("@critical the panel and the tab show one answer while it streams", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    reply: LONG_REPLY,
    wordDelayMs: 80
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })

    await ask(panel, "count for me")
    await expect(answers(panel)).toContainText("word3")
    const tab = await openChatTab(extension, panel)

    /** The tab joins mid-answer: it has the start, follows it, and can stop it. */
    await expect(answers(tab)).toContainText("word1 word2 word3")
    await expect(stopButton(tab)).toBeVisible()
    expect(await answers(tab).innerText()).not.toContain("word60")

    for (const chat of [tab, panel]) {
      await expect(answers(chat)).toContainText(LONG_REPLY, { timeout: 20_000 })
      await expect(stopButton(chat)).toHaveCount(0)
      await expect(questions(chat)).toHaveCount(1)
      await expect(answers(chat)).toHaveCount(1)
    }

    /** The other way round, stopped by the surface that did not ask. */
    await ask(tab, "and again")
    await expect(questions(panel)).toHaveCount(2)
    await expect(answers(panel).last()).toContainText("word4")
    await panel.bringToFront()
    await stopButton(panel).click()
    for (const chat of [tab, panel])
      await expect(stopButton(chat)).toHaveCount(0)
    await expect(answers(tab).last()).not.toContainText("word60")

    for (const chat of [tab, panel]) {
      await chat.reload()
      await expect(questions(chat)).toHaveCount(2)
      await expect(answers(chat)).toHaveCount(2)
      await expect(answers(chat).first()).toContainText(LONG_REPLY)
      await expect(answers(chat).last()).toContainText("word4")
    }
    expect(server.chats).toHaveLength(2)

    /** A follow-up from the panel carries the whole chat, once each. */
    await ask(panel, "one more")
    await expect.poll(() => server.chats.length).toBe(3)
    expect(
      server.chats[2].messages
        ?.filter((message) => message.role !== "system")
        .map((message) => message.role)
    ).toEqual(["user", "assistant", "user", "assistant", "user"])
  } finally {
    await server.close()
  }
})

test("@critical a send from the panel and the tab at once keeps one line of chat", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    reply: SHORT_REPLY,
    wordDelayMs: 60
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await ask(panel, "first")
    await expect(answers(panel)).toContainText(SHORT_REPLY, {
      timeout: 20_000
    })
    const tab = await openChatTab(extension, panel)
    await expect(answers(tab)).toContainText(SHORT_REPLY, {
      timeout: 20_000
    })

    await composer(panel).fill("from the panel")
    await composer(tab).fill("from the tab")
    await Promise.all(
      [panel, tab].map((chat) =>
        chat.evaluate(() => {
          document.querySelector("#chat-input-textarea")?.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true
            })
          )
        })
      )
    )

    for (const chat of [panel, tab]) {
      await expect(questions(chat)).toHaveCount(2)
      await expect(answers(chat)).toHaveCount(2)
      await expect(answers(chat).last()).toContainText(SHORT_REPLY, {
        timeout: 20_000
      })
      await expect(stopButton(chat)).toHaveCount(0)
    }
    expect(server.chats).toHaveLength(2)

    /** The one that lost still has its text, and its question comes after. */
    const waiting = (await composer(panel).inputValue()) ? panel : tab
    await expect(composer(waiting)).toHaveValue(
      waiting === panel ? "from the panel" : "from the tab"
    )
    await composer(waiting).press("Enter")
    await expect(questions(waiting)).toHaveCount(3)
    await expect.poll(() => server.chats.length).toBe(3)
    expect(
      server.chats[2].messages
        ?.filter(({ role }) => role === "user")
        .map(({ content }) =>
          content?.replace(/^.*(first|from the \w+).*$/s, "$1")
        )
        .sort()
    ).toEqual(["first", "from the panel", "from the tab"])
  } finally {
    await server.close()
  }
})

test("@critical no second answer starts while one goes on without its panel", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    reply: (chat) =>
      JSON.stringify(chat.messages?.at(-1)).includes("hello")
        ? SHORT_REPLY
        : LONG_REPLY,
    wordDelayMs: 120
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await ask(panel, "hello")
    await expect(answers(panel)).toContainText(SHORT_REPLY)
    await expect(stopButton(panel)).toHaveCount(0)
    const tab = await openChatTab(extension, panel)
    await expect(answers(tab)).toHaveCount(1)

    /**
     * The tab asks as soon as the next answer shows, before it can follow it.
     * The panel then closes and lets go of the chat while the tab waits for it.
     */
    await composer(tab).fill("and another")
    const asked = tab.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const observer = new MutationObserver(() => {
            const shown = document.querySelectorAll(
              '[data-message-body="assistant"]'
            )
            if (shown.length < 2) return
            observer.disconnect()
            document.querySelector("#chat-input-textarea")?.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                bubbles: true,
                cancelable: true
              })
            )
            resolve()
          })
          observer.observe(document.body, { childList: true, subtree: true })
        })
    )
    await ask(panel, "count for me")
    await asked
    await panel.close()
    await expect(
      tab.getByText("This chat is in use in another window").first()
    ).toBeVisible()
    await expect(composer(tab)).toHaveValue("and another")

    /** The first answer ends whole, and then the question goes out with it. */
    await expect(answers(tab).last()).toContainText(LONG_REPLY, {
      timeout: 30_000
    })
    await expect(stopButton(tab)).toHaveCount(0)
    expect(server.chats).toHaveLength(2)
    await composer(tab).press("Enter")
    await expect.poll(() => server.chats.length).toBe(3)
    expect(JSON.stringify(server.chats[2].messages)).toContain(LONG_REPLY)
  } finally {
    await server.close()
  }
})

test("@critical in a chat tab the current page is the last web page, never the chat", async ({
  extension
}) => {
  const server = await startFakeChatServer({
    model: MODEL,
    pages: PAGES,
    capabilities: ["completion", "vision"]
  })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const first = await extension.context.newPage()
    await first.goto(`${server.origin}/first`)
    const second = await extension.context.newPage()
    await second.goto(`${server.origin}/second`)
    await second.bringToFront()

    const tab = await openChatTab(extension, panel)
    await expect(tab.getByText("“This page”: Second page")).toBeVisible()
    await expect(panel.getByText(/“This page”/)).toHaveCount(0)

    await tab.getByRole("button", { name: "Summarize this page" }).click()
    await expect(composer(tab)).toHaveValue(/^Summarize/)
    await composer(tab).press("Enter")
    await expect(answers(tab)).toHaveText(/Noted\./)
    const prompt = lastPromptText(server.chats)
    expect(prompt).toContain("counts pelicans, forty strong")
    expect(prompt).not.toContain("counts herons")
    expect(prompt).not.toContain("chrome-extension://")

    /** A capture could only show the chat itself, so it says no. */
    await tab.getByRole("button", { name: /^More( options)?:/ }).click()
    await tab.getByRole("button", { name: "Capture screenshot" }).click()
    await expect(
      tab.getByText("Couldn't capture this page", { exact: false }).first()
    ).toBeVisible()

    await first.bringToFront()
    await tab.bringToFront()
    await expect(tab.getByText("“This page”: First page")).toBeVisible()
    await second.close()
    await first.close()
    await expect(tab.getByText(/“This page”/)).toHaveCount(0)
  } finally {
    await server.close()
  }
})

test("@critical text sent from a page goes to the side panel, or to the chat tab without one", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL, pages: PAGES })
  try {
    const setup = await extension.context.newPage()
    await openConfiguredPanel(setup, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const tab = await openChatTab(extension, setup)
    await setup.goto(`${server.origin}/first`)
    await setup.bringToFront()
    const [worker] = extension.context.serviceWorkers()
    const sendSelection = () =>
      worker.evaluate(async () => {
        const [source] = await chrome.tabs.query({
          active: true,
          currentWindow: true
        })
        ;(
          chrome.contextMenus.onClicked as unknown as {
            dispatch: (info: unknown, tab: unknown) => void
          }
        ).dispatch(
          {
            menuItemId: "add-to-local-llm-client",
            selectionText: "counts herons"
          },
          source
        )
      })

    const pending = () =>
      worker.evaluate(async () =>
        Object.keys(await chrome.storage.local.get(null)).filter((key) =>
          key.includes("pending")
        )
      )

    /** Without a click the browser refuses its panel, so the open tab takes it. */
    await sendSelection()
    await expect(composer(tab)).toHaveValue("> counts herons\n")
    await expect.poll(() => isActive(tab)).toBe(true)
    expect(chatTabs(extension)).toHaveLength(1)

    /** With the browser's real side panel open, that takes it instead. */
    await composer(tab).fill("")
    await tab.evaluate(async () => {
      const { windowId } = (await chrome.tabs.getCurrent()) ?? {}
      if (windowId !== undefined) await chrome.sidePanel.open({ windowId })
    })
    await expect
      .poll(() =>
        worker.evaluate(
          async () =>
            (
              await chrome.runtime.getContexts({
                contextTypes: ["SIDE_PANEL" as chrome.runtime.ContextType]
              })
            ).length
        )
      )
      .toBe(1)
    await setup.bringToFront()
    await sendSelection()
    /** Longer than the tab waits for a panel to take the text. */
    await tab.waitForTimeout(3_500)
    expect(await pending()).toEqual([])
    await expect(composer(tab)).toHaveValue("")
    expect(await isActive(tab)).toBe(false)
  } finally {
    await server.close()
  }
})

test("@critical a wide chat tab keeps the chat list open beside the chat", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    await waitForProviderDefaults(panel)
    await ask(panel, "hello there")
    await expect(answers(panel)).toHaveText(/Noted\./)
    const tab = await openChatTab(extension, panel)
    const column = tab.getByRole("complementary", { name: "Chat Sessions" })

    await expect(column).toBeVisible()
    await expect(panel.getByRole("complementary")).toHaveCount(0)
    for (const width of [1920, 1280, 1024]) {
      await tab.setViewportSize({ width, height: 800 })
      await expect(column).toBeVisible()
      expect(
        await tab.evaluate(() => document.documentElement.scrollWidth)
      ).toBe(width)
    }

    const toggle = tab.getByRole("button", { name: "Chat Sessions" })
    await toggle.click()
    await expect(column).toHaveCount(0)
    await toggle.click()
    await expect(column).toBeVisible()

    /** Messages and the box beneath them keep the same edges on a wide screen. */
    await tab.setViewportSize({ width: 1920, height: 800 })
    const answer = await answers(tab).boundingBox()
    const input = await composer(tab).boundingBox()
    expect(answer && input && Math.abs(answer.x - input.x)).toBeLessThan(24)

    for (const width of [900, 360]) {
      await tab.setViewportSize({ width, height: 800 })
      await expect(column).toHaveCount(0)
      expect(
        await tab.evaluate(() => document.documentElement.scrollWidth)
      ).toBe(width)
    }
    await toggle.click()
    await expect(tab.getByRole("dialog")).toBeVisible()
  } finally {
    await server.close()
  }
})
