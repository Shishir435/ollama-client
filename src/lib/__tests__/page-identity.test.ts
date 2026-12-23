import { describe, expect, it } from "vitest"
import { identifyPage, isSamePage } from "../page-identity"
import { createTemporaryChatId, savedChatId } from "../temporary-chat"

const ARTICLE = { url: "https://news.example/krill", title: "Krill" }
const APP = { url: "https://mail.example/#inbox", title: "Mail" }

const same = async (
  before: { url: string; title?: string },
  after: { url: string; title?: string }
) =>
  isSamePage(
    await identifyPage("chat", before),
    await identifyPage("chat", after)
  )

describe("whether a tab still shows the page a chat used", () => {
  it.each([
    ["nothing changed", ARTICLE, ARTICLE],
    ["the title changed in place", ARTICLE, { ...ARTICLE, title: "Live: 2" }],
    [
      "it scrolled to a heading",
      ARTICLE,
      { ...ARTICLE, url: `${ARTICLE.url}#Life_cycle` }
    ],
    [
      "it scrolled to a heading in another script",
      { ...ARTICLE, url: `${ARTICLE.url}#जीवन` },
      ARTICLE
    ],
    [
      "it scrolled while the title gained a count",
      ARTICLE,
      { url: `${ARTICLE.url}#food`, title: "(3) Krill" }
    ]
  ])("yes: %s", async (_name, before, after) => {
    expect(await same(before, after)).toBe(true)
  })

  it.each([
    ["another path", ARTICLE, { ...ARTICLE, url: "https://news.example/cod" }],
    ["another query", ARTICLE, { ...ARTICLE, url: `${ARTICLE.url}?page=2` }],
    [
      "another value in the query",
      { ...ARTICLE, url: "https://shop.example/item?id=1" },
      { ...ARTICLE, url: "https://shop.example/item?id=2" }
    ],
    [
      "another site, same title",
      ARTICLE,
      { ...ARTICLE, url: "https://copy.example/krill" }
    ],
    ["another app view", APP, { ...APP, url: `${APP.url}/184f` }],
    [
      "another route, same title",
      { url: "https://app.example/#/a", title: "App" },
      { url: "https://app.example/#/b", title: "App" }
    ],
    [
      "from the app's front page to a route",
      { url: "https://app.example/", title: "App" },
      { url: "https://app.example/#/b", title: "App" }
    ],
    [
      "another view, told by its title",
      { url: "https://mail.example/#inbox", title: "Inbox" },
      { url: "https://mail.example/#sent", title: "Sent" }
    ],
    [
      "another anchor and no title to tell",
      { url: ARTICLE.url },
      { url: `${ARTICLE.url}#food` }
    ]
  ])("no: %s", async (_name, before, after) => {
    expect(await same(before, after)).toBe(false)
  })

  it("holds no address, and means nothing in another chat", async () => {
    const page = await identifyPage("chat", ARTICLE)
    expect(JSON.stringify(page)).toMatch(
      /^\{"address":"[0-9a-f]{64}","view":"[0-9a-f]{64}"\}$/
    )
    expect(isSamePage(page, await identifyPage("other", ARTICLE))).toBe(false)
  })
})

it("still knows a temporary chat's pages after the chat is kept", async () => {
  const temporary = createTemporaryChatId("research")
  const kept = savedChatId(temporary)
  expect(kept).not.toBe(temporary)
  expect(await identifyPage(kept, ARTICLE)).toEqual(
    await identifyPage(temporary, ARTICLE)
  )
  expect(await identifyPage("chat", ARTICLE)).not.toEqual(
    await identifyPage(kept, ARTICLE)
  )
})
