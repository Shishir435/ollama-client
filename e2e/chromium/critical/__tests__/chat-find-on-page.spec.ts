import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures/extension"
import {
  openConfiguredPanel,
  startFakeChatServer
} from "../../fixtures/fake-chat-server"

/**
 * "Find on this page", with the bundled model and no chat model at all. The
 * fixture mounts the panel in a tab, so the web page is brought to the front
 * and the panel is driven from behind it, as a side panel would be.
 */

const document = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`

const FRIDGE =
  "Because proofing takes so long, many bakers refrigerate the shaped dough until the next morning. The slow rise also gives the bread a deeper flavour, and the oven is free for something else in the evening."
const SCORE =
  "Score the top with a sharp blade just before baking so that the loaf can open where you want it to. A shallow cut at a low angle gives the crust its ear, while a deep one lets the steam escape too early."
const PRIVATE = "Your account recovery code is 48215."
const DISGUISED = "Peppermint vault combination."

const BREAD = document(
  "Baking with sourdough",
  `<p>A starter is flour and water left to ferment on the kitchen counter. Feed it regularly with equal parts of both and it stays active for years, whatever kind of flour you happen to have at home.</p>
  <div style="height:2500px"></div>
  <h2>Shaping</h2><p id="fridge">${FRIDGE}</p>
  <h2>Before the oven</h2><p>${SCORE}</p>
  <table><tr><th>Loaf</th><th>Baking time</th></tr><tr><td>Rye tin loaf</td><td>70 minutes</td></tr></table>
  <x-note></x-note>
  <details id="more"><summary>More</summary><p>Lantern parade tickets cost nine euros.</p></details>
  <iframe src="/tips"></iframe><iframe src="/login"></iframe><iframe src="/disguise"></iframe>
  <script>document.querySelector("x-note").attachShadow({ mode: "closed" }).innerHTML =
    "<p>Marigold petals colour the crumb.</p>"</script>`
)
const PAGES = {
  "/bread": BREAD,
  "/tips": document("Tips", "<p>Turquoise tins rust quickly.</p>"),
  "/login": document("Sign in", `<p>${PRIVATE}</p>`),
  "/late": document("Late", "<p>Saffron threads arrived on Tuesday.</p>"),
  /** An excluded frame whose own frame claims to belong to another site. */
  "/disguise": document(
    "Disguise",
    `<iframe srcdoc="<base href='https://allowed.example/'><p>${DISGUISED}</p>"></iframe>`
  ),
  "/storage": document(
    "Keeping bread",
    "<p>Wrap the finished loaf in a cloth and leave it on the counter for a day or two. Sliced bread freezes well, and the slices go straight into the toaster without thawing first.</p><p>Put leftover dough in the refrigerator overnight and bake it the following day.</p>"
  ),
  "/tools": document(
    "Tools",
    `<nav><a href="/bread">LLM menu entry</a></nav>
    ${Array.from({ length: 11 }, (_, index) => `<h2>Part ${index + 1}</h2><p id="tool-${index + 1}">Part ${index + 1} is about the LLM tool. ${"It runs on the command line and keeps every answer in a small file. ".repeat(index % 3 ? 2 : 6)}</p><div style="height:700px"></div>`).join("\n")}`
  ),
  "/recipe.pdf": document("A page about a PDF", "<p>Walnut rolls.</p>")
}

/** Sites the user excluded, where Settings saves them. */
const exclude = (panel: Page, pattern: string) =>
  panel.evaluate(
    (saved) => chrome.storage.sync.set({ "content-extraction-config": saved }),
    JSON.stringify({ excludedUrlPatterns: [pattern] })
  )

const marks = (page: Page, name = "olc-find-current") =>
  page.evaluate(
    (key) => [...(CSS.highlights.get(key) ?? [])].map(String).join(""),
    name
  )

const inView = (page: Page, selector: string) =>
  page.evaluate((target) => {
    const box = window.document.querySelector(target)?.getBoundingClientRect()
    return !!box && box.top >= 0 && box.bottom <= innerHeight
  }, selector)

test("@critical finds a passage by its meaning without a chat model", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: "unused", pages: PAGES })
  try {
    const page = await extension.context.newPage()
    await page.goto(`${server.origin}/bread`)
    const before = await page.evaluate(() => window.document.body.innerHTML)
    const panel = await extension.context.newPage()
    /** Nothing listens on this port, so there is no model to chat with. */
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: "http://127.0.0.1:9",
      model: "unused"
    })
    await exclude(panel, "/(login|disguise)$")
    await expect(panel.getByText("Works without a chat model.")).toBeVisible()
    await panel
      .getByRole("button", { name: "Find on this page" })
      .last()
      .click()
    const input = panel.getByRole("textbox", {
      name: "What are you looking for?"
    })
    await expect(input).toBeFocused()
    await page.bringToFront()

    await input.fill("putting it in the fridge overnight")
    const results = panel.getByRole("dialog").getByRole("listitem")
    await expect(results.first()).toContainText("refrigerate the shaped dough")
    await expect(results.first()).toContainText("Similar meaning")
    await expect.poll(() => marks(page)).toContain("refrigerate the shaped")
    expect(await inView(page, "#fridge")).toBe(true)
    expect(await page.evaluate(() => window.document.body.innerHTML)).toBe(
      before
    )

    /** Exact words are found in a table, a closed shadow root and a frame. */
    for (const [query, found] of [
      ["Rye tin loaf", "Rye tin loaf | 70 minutes"],
      ["Marigold petals", "Marigold petals colour the crumb."],
      ["Turquoise tins", "Turquoise tins rust quickly."]
    ]) {
      await input.fill(query)
      await expect(results.first()).toContainText(found)
      await expect(results.first()).toContainText("Same words")
    }
    /** The frame at a sign-in address is excluded, like a page there would be. */
    for (const secret of ["account recovery code", "peppermint vault"]) {
      /** A result in between, so "nothing" is never left from the last search. */
      await input.fill("Turquoise tins")
      await expect(results.first()).toContainText(
        "Turquoise tins rust quickly."
      )
      await input.fill(secret)
      await expect(
        panel.getByText("Nothing on this page is close to that.")
      ).toBeVisible()
      await expect(results).toHaveCount(0)
    }
    await expect.poll(() => marks(page, "olc-find")).toBe("")

    /** Text the page adds later is searched too, without moving the page. */
    await input.fill("parking permit office")
    await expect(
      panel.getByText("Nothing on this page is close to that.")
    ).toBeVisible()
    await page.evaluate(() => {
      scrollTo(0, 0)
      const added = window.document.createElement("p")
      added.textContent = "The parking permit office closes at noon."
      window.document.querySelector("main")?.append(added)
    })
    await expect(results.first()).toContainText(
      "The parking permit office closes"
    )
    await expect
      .poll(() => marks(page))
      .toContain("The parking permit office closes")

    /** So are an unfolded section and a frame that is added later. */
    await input.fill("Lantern parade")
    await page.evaluate(() =>
      window.document.querySelector("#more")?.toggleAttribute("open")
    )
    await expect(results.first()).toContainText("Lantern parade tickets")
    await input.fill("Saffron threads")
    await page.evaluate(() => {
      const frame = window.document.createElement("iframe")
      frame.src = "/late"
      window.document.querySelector("main")?.append(frame)
    })
    await expect(results.first()).toContainText("Saffron threads arrived")

    /** The same search goes on in the next page. */
    await input.fill("putting it in the fridge overnight")
    await expect(results.first()).toContainText("refrigerate the shaped dough")
    await page.goto(`${server.origin}/storage`)
    await expect(results.first()).toContainText("in the refrigerator overnight")
    await expect.poll(() => marks(page)).toContain("refrigerator overnight")

    await panel.getByRole("button", { name: "Close", exact: true }).click()
    await expect.poll(() => page.evaluate(() => CSS.highlights.size)).toBe(0)
    expect(server.chats).toEqual([])
  } finally {
    await server.close()
  }
})

test("@critical every match of a word is listed down the page, and the arrows go through them", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: "unused", pages: PAGES })
  try {
    const page = await extension.context.newPage()
    await page.goto(`${server.origin}/tools`)
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: "http://127.0.0.1:9",
      model: "unused"
    })
    await panel
      .getByRole("button", { name: "Find on this page" })
      .last()
      .click()
    const dialog = panel.getByRole("dialog")
    const input = dialog.getByRole("textbox")
    await page.bringToFront()
    await input.fill("llm")
    await expect(dialog.getByText("1 of 12", { exact: true })).toBeVisible()
    await expect(dialog.getByText("↑↓ to move")).toBeVisible()
    const results = dialog.getByRole("listitem")
    for (const [index, text] of (await results.allInnerTexts()).entries())
      expect(text).toContain(index < 11 ? `Part ${index + 1}` : "menu entry")
    const isAt = async (part: number) => {
      await expect
        .poll(() => marks(page))
        .toContain(`Part ${part} is about the LLM`)
      await expect.poll(() => inView(page, `#tool-${part}`)).toBe(true)
    }
    await isAt(1)
    await input.press("ArrowDown")
    await isAt(2)

    /** After a click the arrows go on from there, and typing still searches. */
    await results.nth(6).click()
    await isAt(7)
    await panel.keyboard.press("ArrowDown")
    await isAt(8)
    await dialog.getByRole("button", { name: "Next match" }).click()
    await isAt(9)
    await panel.keyboard.press("ArrowUp")
    await isAt(8)
    await panel.keyboard.type(" tool")
    await expect(input).toHaveValue("llm tool")
    await expect(dialog.getByText("1 of 11", { exact: true })).toBeVisible()
  } finally {
    await server.close()
  }
})

test("@critical a PDF is searched, and opened at the page of a match", async ({
  extension
}) => {
  const server = await startFakeChatServer({ model: "unused", pages: PAGES })
  try {
    const page = await extension.context.newPage()
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: "http://127.0.0.1:9",
      model: "unused"
    })
    await panel
      .getByRole("button", { name: "Find on this page" })
      .last()
      .click()
    const dialog = panel.getByRole("dialog")
    const input = dialog.getByRole("textbox")
    await page.bringToFront()
    await page
      .goto(`${server.origin}/files/text.pdf`, { waitUntil: "commit" })
      .catch(() => {})
    await input.fill("zephyr protocol")
    const result = dialog.getByRole("listitem").first()
    await expect(result).toContainText("mentions the zephyr protocol")
    await expect(result).toContainText("Page 2")
    await result.click()
    await expect
      .poll(() =>
        panel.evaluate(
          async () =>
            (await chrome.tabs.query({ url: "*://*/files/*" }))[0]?.url
        )
      )
      .toContain("/files/text.pdf#page=2")
    /** The address alone does not turn the page in the browser's viewer. */
    await expect
      .poll(async () => {
        for (const frame of page.frames()) {
          const shown = frame.locator("#pageSelector")
          if (await shown.count()) return shown.inputValue()
        }
      })
      .toBe("2")
    /** The search stays open, so the next match is one key away. */
    await expect(result).toBeVisible()

    /** A page about a file is a page, whatever its address ends in. */
    await page.goto(`${server.origin}/recipe.pdf`)
    await input.fill("Walnut rolls")
    await expect(dialog.getByRole("listitem").first()).toContainText(
      "Walnut rolls."
    )
  } finally {
    await server.close()
  }
})

test("@critical says why a page cannot be searched", async ({ extension }) => {
  const server = await startFakeChatServer({ model: "fixture", pages: PAGES })
  try {
    const page = await extension.context.newPage()
    const panel = await extension.context.newPage()
    await openConfiguredPanel(panel, extension.extensionId, {
      origin: server.origin,
      model: "fixture"
    })
    await exclude(panel, "/login$")
    /** Beside "Summarize this page", for people who never try the header. */
    await panel
      .getByRole("group", { name: "Suggested prompts" })
      .getByRole("button", { name: "Find on this page" })
      .click()
    await page.bringToFront()
    for (const [url, why] of [
      [
        "chrome://version",
        "The browser doesn’t let extensions read this page."
      ],
      [`${server.origin}/files/scanned.pdf`, "This PDF has no selectable text"],
      [`${server.origin}/login`, "This page is excluded"],
      [`${server.origin}/bread`, "Describe it in your own words."]
    ]) {
      /** The browser ends the navigation itself when it opens its PDF viewer. */
      await page.goto(url, { waitUntil: "commit" }).catch(() => {})
      await expect(panel.getByText(why)).toBeVisible()
    }

    /** Excluding the open page ends the search in it and removes the marks. */
    await panel
      .getByRole("textbox", { name: "What are you looking for?" })
      .fill("Rye tin loaf")
    await expect.poll(() => marks(page)).toContain("Rye tin loaf")
    await exclude(panel, "/bread$")
    await expect(panel.getByText("This page is excluded")).toBeVisible()
    await expect(panel.getByRole("dialog").getByRole("listitem")).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => CSS.highlights.size)).toBe(0)
    await exclude(panel, "/login$")
    await expect.poll(() => marks(page)).toContain("Rye tin loaf")

    await panel.evaluate(() =>
      chrome.storage.sync.set({ "browser-tab-access": JSON.stringify(false) })
    )
    const off = panel.getByText("Reading pages is turned off in Settings.")
    /** At once in the open page, and in the next one. */
    await expect(off).toBeVisible()
    await page.goto(`${server.origin}/storage`)
    await expect(off).toBeVisible()
  } finally {
    await server.close()
  }
})
