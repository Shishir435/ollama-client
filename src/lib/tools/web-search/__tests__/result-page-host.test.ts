import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchResultPage, resultPageText } from "../result-page-host"

const answer = (
  body: BodyInit,
  { type = "text/html; charset=utf-8", status = 200, url = "" } = {}
) => {
  const response = new Response(body, {
    status,
    headers: { "content-type": type }
  })
  Object.defineProperty(response, "url", { value: url })
  const fetch = vi.fn().mockResolvedValue(response)
  vi.stubGlobal("fetch", fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe("a search result's page", () => {
  it("keeps the text and drops what stands around it", () => {
    const text = resultPageText(
      `<body><nav>Menu</nav><main><h1>Pelicans</h1><p>They eat fish.</p>
       <script>track()</script></main><footer>Imprint</footer></body>`,
      "https://example.com/birds"
    )
    expect(text).toContain("Pelicans")
    expect(text).toContain("They eat fish.")
    expect(text).not.toMatch(/Menu|Imprint|track/)
  })

  it("is asked for without cookies or a referrer", async () => {
    const fetch = answer("<p>Hello</p>", { url: "https://example.com/" })
    await expect(fetchResultPage("https://example.com/")).resolves.toEqual({
      ok: true,
      text: "Hello"
    })
    expect(fetch).toHaveBeenCalledWith(
      "https://example.com/",
      expect.objectContaining({
        credentials: "omit",
        referrerPolicy: "no-referrer"
      })
    )
  })

  it("is read in the character set it names", async () => {
    answer(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
      type: "text/html; charset=iso-8859-1",
      url: "https://example.com/"
    })
    await expect(
      fetchResultPage("https://example.com/")
    ).resolves.toMatchObject({ text: "café" })
  })

  it("is not asked for on this computer or the local network", async () => {
    const fetch = answer("<p>router</p>")
    for (const url of [
      "http://localhost/",
      "http://10.0.0.1/",
      "http://0.0.0.0/",
      "http://2130706433/",
      "http://[::ffff:127.0.0.1]/",
      "http://[fe90::1]/",
      "http://printer/",
      "file:///etc"
    ])
      expect((await fetchResultPage(url)).ok).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("is not followed to another address", async () => {
    const fetch = answer("<p>text</p>", { url: "https://example.com/" })
    await fetchResultPage("https://example.com/")
    expect(fetch).toHaveBeenCalledWith(
      "https://example.com/",
      expect.objectContaining({ redirect: "error" })
    )
  })

  it("is dropped when it fails or is no page", async () => {
    for (const options of [
      { status: 403, url: "https://example.com/" },
      { type: "application/pdf", url: "https://example.com/" }
    ]) {
      answer("<p>secret</p>", options)
      expect((await fetchResultPage("https://example.com/")).ok).toBe(false)
    }
  })
})
