import { describe, expect, it } from "vitest"
import { HtmlLoader } from "../html-loader"

describe("HtmlLoader", () => {
  describe("load", () => {
    it("should convert simple HTML to Markdown", async () => {
      const html = `
        <h1>Title</h1>
        <p>This is a paragraph.</p>
        <ul>
          <li>Item 1</li>
          <li>Item 2</li>
        </ul>
      `

      const loader = new HtmlLoader({
        html,
        url: "test.html"
      })

      const docs = await loader.load()

      expect(docs).toHaveLength(1)
      expect(docs[0].pageContent).toContain("# Title")
      expect(docs[0].pageContent).toContain("This is a paragraph")
      // Turndown formats list items with leading spaces
      expect(docs[0].pageContent).toContain("*   Item 1")
      expect(docs[0].pageContent).toContain("*   Item 2")
      expect(docs[0].metadata.source).toBe("test.html")
      expect(docs[0].metadata.type).toBe("html")
    })

    it("should preserve links in Markdown", async () => {
      const html = `<p>Visit <a href="https://example.com">this link</a></p>`

      const loader = new HtmlLoader({
        html,
        url: "test.html"
      })

      const docs = await loader.load()

      expect(docs[0].pageContent).toContain("[this link](https://example.com)")
    })

    it("should handle code blocks", async () => {
      const html = `<pre><code>const x = 42;</code></pre>`

      const loader = new HtmlLoader({
        html,
        url: "test.html"
      })

      const docs = await loader.load()

      expect(docs[0].pageContent).toContain("```")
      expect(docs[0].pageContent).toContain("const x = 42;")
    })

    it("should handle empty HTML", async () => {
      const html = ""

      const loader = new HtmlLoader({
        html,
        url: "test.html"
      })

      const docs = await loader.load()

      expect(docs).toHaveLength(1)
      expect(docs[0].pageContent).toBe("")
    })

    it("drops stylesheets, scripts and the document head", async () => {
      const html = `<!DOCTYPE html><html><head><title>Ollama Client</title>
        <style>.note[role=group] * { color: red; }</style>
        <script>window.track = true</script></head>
        <body><h1>Guide</h1><p>Readable text.</p>
        <noscript>Enable JavaScript</noscript>
        <template><p>Hidden template</p></template>
        <style>body { margin: 0 }</style></body></html>`

      const docs = await new HtmlLoader({ html, url: "page.html" }).load()
      const text = docs[0].pageContent

      expect(text).toContain("# Guide")
      expect(text).toContain("Readable text.")
      for (const leaked of [
        "Ollama Client",
        "color: red",
        "role=group",
        "window.track",
        "Enable JavaScript",
        "Hidden template",
        "margin: 0"
      ])
        expect(text).not.toContain(leaked)
    })
  })
})
