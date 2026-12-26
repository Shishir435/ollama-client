import type { ServerResponse } from "node:http"
import type { Page } from "@playwright/test"
import { type ExtensionSession, expect, test } from "../../fixtures/extension"
import {
  type ChatBody,
  type FakeChatServer,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"
import {
  holdDatabase,
  makeDatabaseHoldable,
  releaseDatabase
} from "../../fixtures/held-database"
import {
  findInExtensionStorage,
  findInProfile
} from "../../fixtures/storage-scan"

const MODEL = "fixture-chat"
const lastQuestion = (chat: ChatBody) => chat.messages?.at(-1)?.content ?? ""
/** The model repeats the question, so an answer carries the marker as well. */
const answerTo = (text: string) => `Answer to ${text}`

const startServer = (
  onChat?: (chat: ChatBody, response: ServerResponse) => boolean
) =>
  startFakeChatServer({
    model: MODEL,
    capabilities: ["completion", "tools"],
    reply: (chat) => answerTo(lastQuestion(chat).split("\n").at(-1) ?? ""),
    onChat
  })

const openPanel = async (
  extension: ExtensionSession,
  server: FakeChatServer
): Promise<Page> => {
  const panel = await extension.context.newPage()
  await recordLeases(panel)
  await panel.setViewportSize({ width: 420, height: 720 })
  await openConfiguredPanel(panel, extension.extensionId, {
    origin: server.origin,
    model: MODEL
  })
  await composer(panel).waitFor()
  return panel
}
const composer = (panel: Page) => panel.locator("#chat-input-textarea")
const button = (panel: Page, name: string) =>
  panel.getByRole("button", { name, exact: true })
const banner = (panel: Page) =>
  panel.getByRole("region", { name: "Temporary chat" })
const leaveDialog = (panel: Page) =>
  panel.getByRole("alertdialog", { name: "Leave this temporary chat?" })

const ask = async (panel: Page, text: string) => {
  await composer(panel).fill(text)
  await composer(panel).press("Enter")
}
const askAndRead = async (panel: Page, text: string) => {
  await ask(panel, text)
  await expect(panel.getByText(answerTo(text))).toBeVisible({ timeout: 30_000 })
  await expect(button(panel, "Stop generation")).toHaveCount(0)
}
const startTemporaryChat = async (panel: Page) => {
  await button(panel, "New temporary chat").click()
  await expect(banner(panel)).toBeVisible()
}

/** Rows the database owner still answers for, wherever it keeps them. */
const rowsOf = (page: Page, chatId: string): Promise<number> =>
  page.evaluate(async (id) => {
    const response = (await chrome.runtime.sendMessage({
      type: "persistence-rpc",
      request: {
        op: "query",
        sql: "SELECT id FROM messages WHERE sessionId = ?",
        bind: [id]
      }
    })) as { ok: boolean; result: unknown[]; error?: string }
    if (!response.ok) throw new Error(response.error)
    return response.result.length
  }, chatId)

/** The id of the open temporary chat, from the port that keeps it alive. */
const recordLeases = (page: Page) =>
  page.addInitScript(() => {
    const leases: string[] = []
    Object.assign(window, { __leases: leases })
    if (!globalThis.chrome?.runtime?.connect) return
    const connect = chrome.runtime.connect.bind(chrome.runtime)
    chrome.runtime.connect = ((info: { name?: string }) => {
      const [kind, id] = (info?.name ?? "").split("/")
      if (kind === "temporary-chat-lease") leases.push(id)
      return connect(info)
    }) as typeof chrome.runtime.connect
  })
/** Keeps an opened chat's messages from arriving. */
const holdReads = (page: Page) => holdDatabase(page, "AS hidden FROM messages")
const openChatId = async (page: Page): Promise<string> =>
  (await page.evaluate(() =>
    (window as unknown as { __leases: string[] }).__leases.at(-1)
  )) ?? ""

test("@critical a temporary chat leaves nothing in storage until it is kept", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const server = await startServer()
  try {
    const panel = await openPanel(extension, server)
    /** A second page of the extension searches, so it can go on after the panel closes. */
    const inspector = await extension.context.newPage()
    await inspector.goto(
      `chrome-extension://${extension.extensionId}/manifest.json`
    )
    const stored = (text: string) => findInExtensionStorage(inspector, text)

    /** The search finds an ordinary chat, so finding nothing means something. */
    const ordinary = "marker-ordinary-5d1e"
    await askAndRead(panel, ordinary)
    await expect
      .poll(async () => (await stored(ordinary)).join(), { timeout: 30_000 })
      .toContain("opfs")
    expect(findInProfile(extension.userDataDir, ordinary)).not.toEqual([])

    await startTemporaryChat(panel)
    await expect(banner(panel)).toContainText(
      "This chat is not saved in this extension."
    )
    const secret = "marker-temporary-93ac"
    await askAndRead(panel, `${secret} one`)
    await askAndRead(panel, `${secret} two`)
    expect(server.chats.at(-1)?.messages?.length).toBeGreaterThan(2)
    /** The browser itself remembers form fields of open tabs. */
    await composer(panel).fill(`${secret} unsent`)
    /** Past the delay of every debounced write and of memory indexing. */
    await panel.waitForTimeout(3_000)
    expect(await stored(secret)).toEqual([])
    expect(await stored("temporary-chat:")).toEqual([])
    expect(await stored("temporary-turn:")).toEqual([])
    expect(findInProfile(extension.userDataDir, secret)).toEqual([])
    await composer(panel).fill("")

    /** History never lists it. */
    await button(panel, "Chat Sessions").click()
    const history = panel.getByRole("dialog", { name: "Chat Sessions" })
    await expect(history.getByText(ordinary).first()).toBeVisible()
    await expect(history.getByText(secret)).toHaveCount(0)

    /** Leaving asks first, and staying loses nothing. */
    await history.getByText(ordinary).first().click()
    await expect(leaveDialog(panel)).toBeVisible()
    await button(panel, "Cancel").click()
    await expect(banner(panel)).toBeVisible()
    await expect(panel.getByText(answerTo(`${secret} two`))).toBeVisible()

    await expect(history).toHaveCount(0)
    await button(panel, "New chat").click()
    await button(panel, "Leave chat").click()
    await expect(banner(panel)).toHaveCount(0)
    await expect(panel.getByText(secret)).toHaveCount(0)
    await panel.waitForTimeout(2_000)
    expect(await stored(secret)).toEqual([])

    /** One that is kept is an ordinary chat from then on. */
    await startTemporaryChat(panel)
    const kept = "marker-kept-b27f"
    await askAndRead(panel, `${kept} one`)
    await askAndRead(panel, `${kept} two`)
    expect(await stored(kept)).toEqual([])
    await button(panel, "Keep this chat").click()
    await expect(banner(panel)).toHaveCount(0)
    await expect(panel.getByText("Chat saved")).toBeVisible()
    await expect.poll(async () => (await stored(kept)).join()).toContain("opfs")
    expect(await stored("temporary-chat:")).toEqual([])
    expect(await stored("temporary-turn:")).toEqual([])
    await askAndRead(panel, `${kept} three`)
    await panel.reload()
    await composer(panel).waitFor()
    await expect(panel.getByText(answerTo(`${kept} three`))).toBeVisible()
    const text = (await panel.locator("body").innerText()) ?? ""
    const order = ["one", "two", "three"].flatMap((word) => [
      text.indexOf(`${kept} ${word}`),
      text.indexOf(answerTo(`${kept} ${word}`))
    ])
    expect(order.every((at) => at >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))

    /** Another one left open with a draft in it when the browser quits. */
    await startTemporaryChat(panel)
    await askAndRead(panel, `${secret} last`)
    await composer(panel).fill(`${secret} unsent`)
    await panel.waitForTimeout(3_000)

    /** The raw profile, after a clean shutdown has written everything out. */
    await extension.context.close()
    expect(findInProfile(extension.userDataDir, secret)).toEqual([])
    expect(findInProfile(extension.userDataDir, kept)).not.toEqual([])
  } finally {
    await server.close()
  }
})

test("@critical a question sent before an opened chat has loaded follows its last message", async ({
  extension
}) => {
  const server = await startServer()
  try {
    const panel = await openPanel(extension, server)
    await makeDatabaseHoldable(panel)
    await panel.reload()
    await composer(panel).waitFor()
    const kept = "marker-early-6e20"
    const sendWhileHeld = async (text: string) => {
      await ask(panel, text)
      /** Long enough for a send that does not wait to be saved. */
      await panel.waitForTimeout(1_000)
      await releaseDatabase(panel)
      await expect(panel.getByText(answerTo(text))).toBeVisible({
        timeout: 30_000
      })
      await expect(button(panel, "Stop generation")).toHaveCount(0)
    }
    /** What the model was given, and what is left on screen after a reload. */
    const expectWholeChat = async (words: string[]) => {
      const sent = JSON.stringify(server.chats.at(-1)?.messages)
      for (const word of words) expect(sent).toContain(`${kept} ${word}`)
      await panel.reload()
      await composer(panel).waitFor()
      for (const word of words) {
        await expect(
          panel.getByText(`${kept} ${word}`, { exact: true }).last()
        ).toBeVisible()
        await expect(panel.getByText(answerTo(`${kept} ${word}`))).toBeVisible()
      }
      await expect(panel.getByText("2 / 2")).toHaveCount(0)
    }

    await startTemporaryChat(panel)
    await askAndRead(panel, `${kept} one`)
    await holdReads(panel)
    await button(panel, "Keep this chat").click()
    await expect(banner(panel)).toHaveCount(0)
    await sendWhileHeld(`${kept} two`)
    await expectWholeChat(["one", "two"])

    /** The same for a saved chat picked from the list. */
    await button(panel, "New chat").click()
    await expect(panel.getByText(answerTo(`${kept} two`))).toHaveCount(0)
    await askAndRead(panel, "marker-other-1b9d")
    await button(panel, "Chat Sessions").click()
    const history = panel.getByRole("dialog", { name: "Chat Sessions" })
    await holdReads(panel)
    await history.getByText(`${kept} one`).first().click()
    await expect(history).toHaveCount(0)
    await sendWhileHeld(`${kept} three`)
    await expectWholeChat(["one", "two", "three"])
  } finally {
    await server.close()
  }
})

test("@critical a question sent while a new chat opens goes to that chat", async ({
  extension
}) => {
  const server = await startServer()
  try {
    const panel = await openPanel(extension, server)
    await makeDatabaseHoldable(panel)
    await panel.reload()
    await composer(panel).waitFor()
    await askAndRead(panel, "marker-left-behind")

    for (const [name, text] of [
      ["New chat", "marker-first-new"],
      ["New temporary chat", "marker-second-new"]
    ]) {
      const before = server.chats.length
      await holdDatabase(panel, "INSERT INTO sessions")
      await button(panel, name).click()
      await ask(panel, text)
      await panel.waitForTimeout(500)
      expect(server.chats).toHaveLength(before)
      await releaseDatabase(panel)
      await expect(panel.getByText(answerTo(text))).toBeVisible({
        timeout: 30_000
      })
      await expect(button(panel, "Stop generation")).toHaveCount(0)
      expect(JSON.stringify(server.chats.at(-1)?.messages)).not.toContain(
        "marker-left-behind"
      )
      await expect(panel.getByText("marker-left-behind")).toHaveCount(0)
    }
    await expect(banner(panel)).toBeVisible()
  } finally {
    await server.close()
  }
})

test("@critical stop, a failed answer, retry and edit work in a temporary chat, and closing the panel ends it", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const secret = "marker-lifecycle-41f8"
  let failed = false
  let openAnswers = 0
  const partial = (response: ServerResponse) =>
    response.write(
      `${JSON.stringify({ model: MODEL, message: { role: "assistant", content: `Half of ${secret}` }, done: false })}\n`
    )
  const server = await startServer((chat, response) => {
    const question = lastQuestion(chat)
    if (question.includes("hold")) {
      openAnswers += 1
      response.on("close", () => {
        openAnswers -= 1
      })
      partial(response)
      return true
    }
    if (question.includes("fail") && !failed) {
      failed = true
      partial(response)
      setTimeout(() => response.socket?.destroy(), 150)
      return true
    }
    return false
  })
  try {
    const panel = await openPanel(extension, server)
    panel.on("dialog", (dialog) => void dialog.accept())
    const inspector = await extension.context.newPage()
    await inspector.goto(
      `chrome-extension://${extension.extensionId}/manifest.json`
    )
    const stored = () => findInExtensionStorage(inspector, secret)
    await startTemporaryChat(panel)

    await ask(panel, `hold ${secret} stop`)
    await expect(panel.getByText(`Half of ${secret}`)).toBeVisible()
    await expect(button(panel, "Keep this chat")).toBeDisabled()
    await button(panel, "Stop generation").click()
    await expect(button(panel, "Stop generation")).toHaveCount(0)
    await expect.poll(() => openAnswers).toBe(0)
    await expect(button(panel, "Keep this chat")).toBeEnabled()

    await ask(panel, `fail ${secret}`)
    await panel
      .getByRole("alert")
      .getByRole("button", { name: "Retry" })
      .click({ timeout: 30_000 })
    await expect(panel.getByText(answerTo(`fail ${secret}`))).toBeVisible({
      timeout: 30_000
    })

    /** The user's own message, edited in place. */
    const question = panel.getByText(`fail ${secret}`, { exact: true }).first()
    await question.hover()
    await button(panel, "Edit").last().click()
    const editor = panel.locator("textarea:not(#chat-input-textarea)")
    await editor.fill(`edited ${secret}`)
    await button(panel, "Save without resending").click()
    await expect(editor).toHaveCount(0)
    await expect(panel.getByText(`edited ${secret}`)).toBeVisible()
    await panel.waitForTimeout(2_000)
    expect(await stored()).toEqual([])

    /** A file would have to be stored to be read, so it is refused with the reason. */
    await panel
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(secret)
      })
    await expect(
      panel.getByText("Attaching a file stores it in this extension")
    ).toBeVisible()
    expect(await stored()).toEqual([])

    /** Closing the panel mid-answer ends the answer and the chat. */
    await ask(panel, `hold ${secret} close`)
    await expect.poll(() => openAnswers).toBe(1)
    const chatId = await openChatId(panel)
    expect(await rowsOf(inspector, chatId)).toBeGreaterThan(4)
    await panel.close()
    await expect.poll(() => openAnswers).toBe(0)
    await expect.poll(() => rowsOf(inspector, chatId)).toBe(0)
    await inspector.waitForTimeout(2_000)
    expect(await rowsOf(inspector, chatId)).toBe(0)
    expect(await stored()).toEqual([])

    const reopened = await extension.context.newPage()
    await reopened.goto(
      `chrome-extension://${extension.extensionId}/sidepanel.html`
    )
    await composer(reopened).waitFor()
    await expect(banner(reopened)).toHaveCount(0)
    await expect(reopened.getByText(secret)).toHaveCount(0)
  } finally {
    await server.close()
  }
})

test("@critical a temporary chat stays open while the chat tab saves another one", async ({
  extension
}) => {
  const server = await startServer()
  try {
    const panel = await openPanel(extension, server)
    await askAndRead(panel, "marker-saved-one")
    const opened = extension.context.waitForEvent("page")
    await button(panel, "Open in tab").click()
    const tab = await opened
    await composer(tab).waitFor()

    const secret = "marker-beside-77c0"
    await startTemporaryChat(panel)
    await expect(button(panel, "Open in tab")).toHaveCount(0)
    await askAndRead(panel, `${secret} panel`)

    await askAndRead(tab, "marker-saved-two")
    await expect(tab.getByText(secret)).toHaveCount(0)
    await expect(banner(panel)).toBeVisible()
    await expect(panel.getByText(answerTo(`${secret} panel`))).toBeVisible()
    await askAndRead(panel, `${secret} again`)
    await expect(panel.getByText(answerTo(`${secret} panel`))).toBeVisible()

    /** In the tab as well, and its address must not name the chat. */
    await startTemporaryChat(tab)
    await askAndRead(tab, `${secret} tab`)
    expect(tab.url()).not.toContain("#")
    await askAndRead(panel, `${secret} last`)
    await expect(tab.getByText(answerTo(`${secret} tab`))).toBeVisible()
    await extension.context.close()
    expect(findInProfile(extension.userDataDir, secret)).toEqual([])
    /** Chrome caches the worker's own code, which names the prefix. */
    expect(
      findInProfile(extension.userDataDir, "temporary-chat:").filter(
        (path) => !path.includes("ScriptCache")
      )
    ).toEqual([])
  } finally {
    await server.close()
  }
})
