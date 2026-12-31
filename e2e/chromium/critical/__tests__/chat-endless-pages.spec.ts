import type { BrowserContext, Page } from "@playwright/test"
import { expect, test } from "../../fixtures/extension"
import {
  ask,
  type FakeChatServer,
  lastPromptText,
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/** Lists that hold most of their rows back until someone scrolls to them. */

const MODEL = "fixture-chat"
const ROWS = 60
const ROW_HEIGHT = 120

const page = (title: string, body: string, script: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0} article{height:${ROW_HEIGHT}px;overflow:hidden;box-sizing:border-box}</style></head>
<body><h1>${title}</h1>${body}<script>
const list = document.querySelector("main")
const row = (i, filler = "") => {
  const item = document.createElement("article")
  item.innerHTML = "<h2>Entry number " + i + ".</h2><p>The harbour crew mended boat " + (i * 7) + " before the storm came in. " + filler + "</p>"
  return item
}
${script}
</script></body></html>`

/** Adds rows a moment after the reader comes near the end, as feeds do. */
const appending = (last: number, filler: string) => `
let next = 0, busy = false
const add = () => { for (let j = 0; j < 10 && next < ${last}; j++) list.append(row(next++, ${filler})) }
add()
addEventListener("scroll", () => {
  const { scrollTop, clientHeight, scrollHeight } = document.documentElement
  if (busy || next >= ${last} || scrollTop + clientHeight < scrollHeight - 300) return
  busy = true
  setTimeout(() => { add(); busy = false }, 100)
})`

/** Keeps only the rows on screen, so no single moment has the whole list. */
const dropping = (row: string, height = ROW_HEIGHT, spare = 2) => `
list.style.cssText = "position:relative;height:${ROWS * height}px"
const draw = () => {
  const first = Math.max(0, Math.floor(scrollY / ${height}) - ${spare})
  const last = Math.min(${ROWS}, first + Math.ceil(innerHeight / ${height}) + ${2 * spare})
  list.replaceChildren()
  for (let i = first; i < last; i++) {
    const item = ${row}
    item.style.cssText = "position:absolute;top:" + i * ${height} + "px"
    list.append(item)
  }
}
draw()
addEventListener("scroll", draw)`

const PAGES = {
  "/endless": page("Endless list", "<main></main>", appending(ROWS, '""')),
  "/dropping": page("Dropping list", "<main></main>", dropping("row(i)")),
  /** Rows as short as a counter are part of the list all the same. */
  "/short": page(
    "Short list",
    "<main></main>",
    dropping(
      'Object.assign(document.createElement("article"), { textContent: "Entry number " + i + "." })'
    )
  ),
  /** Two or three captions on a screen, as in a list of photos. */
  "/tall": page(
    "Tall list",
    "<main></main>",
    dropping(
      'Object.assign(document.createElement("article"), { textContent: "Entry number " + i + "." })',
      400,
      0
    )
  ),
  "/button": page(
    "Button list",
    "<main></main><button>Load more</button>",
    `
const button = document.querySelector("button")
let next = 0
const add = () => {
  for (let j = 0; j < 10 && next < ${ROWS}; j++) list.append(row(next++))
  if (next >= ${ROWS}) button.remove()
}
add()
button.onclick = () => setTimeout(add, 100)`
  ),
  "/feed": page(
    "Feed without end",
    "<main></main>",
    appending(100_000, '("Entry " + next + " says more. ").repeat(150)')
  )
}

const stagePage = async (
  context: BrowserContext,
  panel: Page,
  server: FakeChatServer,
  path: string,
  title: string
): Promise<Page> => {
  const starter = panel.getByRole("button", { name: "Summarize this page" })
  await expect(starter).toBeVisible()
  const tab = await context.newPage()
  await tab.goto(`${server.origin}${path}`)
  await tab.bringToFront()
  /** The fixture mounts the panel in a tab, so the page stays the active one. */
  await starter.dispatchEvent("click")
  await expect(panel.getByTitle(title, { exact: true })).toBeVisible({
    timeout: 30_000
  })
  return tab
}

for (const [path, title] of [
  ["/endless", "Endless list"],
  ["/dropping", "Dropping list"],
  ["/short", "Short list"],
  ["/tall", "Tall list"],
  ["/button", "Button list"]
]) {
  test(`@critical every row is read: ${title}`, async ({ extension }) => {
    const server = await startFakeChatServer({ model: MODEL, pages: PAGES })
    try {
      const panel = await extension.context.newPage()
      await openConfiguredPanel(panel, extension.extensionId, {
        origin: server.origin,
        model: MODEL
      })
      const tab = await stagePage(extension.context, panel, server, path, title)
      /** Reading leaves the page where its reader had it. */
      expect(await tab.evaluate(() => scrollY)).toBe(0)
      await panel.bringToFront()
      await ask(panel, server, "Summarize this page")
      const prompt = lastPromptText(server.chats)
      const missing = Array.from({ length: ROWS }, (_, i) => i).filter(
        (i) => !prompt.includes(`Entry number ${i}.`)
      )
      expect(missing).toEqual([])
    } finally {
      await server.close()
    }
  })
}

test("@critical a feed without end is read in parts, further on request", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: MODEL, pages: PAGES })
  try {
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: MODEL
    })
    const tab = await stagePage(
      extension.context,
      panel,
      server,
      "/feed",
      "Feed without end"
    )
    await panel
      .getByRole("button", { name: /Feed without end/ })
      .first()
      .dispatchEvent("click")
    const sheet = panel.getByRole("dialog")
    await expect(sheet.getByText("The page goes on below this.")).toBeVisible()
    const lastEntry = async () =>
      Math.max(
        ...[
          ...((await sheet.textContent()) ?? "").matchAll(/Entry number (\d+)/g)
        ].map(([, number]) => Number(number))
      )
    const before = await lastEntry()
    expect(before).toBeGreaterThan(20)

    await tab.bringToFront()
    await sheet
      .getByRole("button", { name: "Keep reading" })
      .dispatchEvent("click")
    await expect.poll(lastEntry, { timeout: 30_000 }).toBeGreaterThan(before)
    expect(await sheet.textContent()).toContain("Entry number 0.")
  } finally {
    await server.close()
  }
})
