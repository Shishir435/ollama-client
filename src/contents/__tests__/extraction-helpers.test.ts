import { describe, expect, it } from "vitest"
import {
  detectSiteProfile,
  htmlToText,
  measureReliability,
  quickHash
} from "../extraction-helpers"

describe("htmlToText", () => {
  it("strips HTML tags", () => {
    expect(htmlToText("<p>hello <b>world</b></p>")).toBe("hello world")
  })

  it("collapses whitespace the way the page shows it", () => {
    expect(htmlToText("<div>  a\n\n\nb   </div>")).toBe("a b")
  })

  it("handles empty and unclosed input", () => {
    expect(htmlToText("")).toBe("")
    expect(htmlToText("<div><b>still here")).toBe("still here")
  })

  it("keeps headings, paragraphs and line breaks", () => {
    expect(
      htmlToText(
        "<h2>Results</h2><p>First<br>line.</p><p>Second.</p><div>Run</div><div>Stop</div>"
      )
    ).toBe("## Results\n\nFirst\nline.\n\nSecond.\n\nRun\nStop")
  })

  it("keeps nested and numbered lists", () => {
    expect(
      htmlToText(
        '<ul><li>Fruit<ul><li>Pear</li></ul></li><li><p>Nuts</p></li><li><img src="x"></li></ul><ol start="3"><li>Third</li><li>Fourth</li></ol>'
      )
    ).toBe("- Fruit\n  - Pear\n- Nuts\n\n3. Third\n4. Fourth")
  })

  it("keeps a table's values beside their columns, empty cells included", () => {
    expect(
      htmlToText(
        "<table><thead><tr><th>Step</th><th>Base</th><th>Ours</th></tr></thead><tbody><tr><td>ask</td><td></td><td><p>80%</p></td></tr></tbody></table>"
      )
    ).toBe("| Step | Base | Ours |\n| --- | --- | --- |\n| ask |  | 80% |")
  })

  it("reads a table used for layout as ordinary text", () => {
    expect(
      htmlToText(
        "<table><tr><td><p>Intro</p><table><tr><td>a</td><td>b</td></tr></table></td></tr></table>"
      )
    ).toBe("Intro\n\n| a | b |")
  })

  it("keeps the indentation of code and leaves scripts out", () => {
    expect(
      htmlToText(
        "<p>Run:</p><pre><code>if x:\n    go()\n</code></pre><script>track()</script><style>p{}</style>"
      )
    ).toBe("Run:\n\n```\nif x:\n    go()\n```")
  })
})

describe("quickHash", () => {
  it("is deterministic", () => {
    expect(quickHash("hello world")).toBe(quickHash("hello world"))
  })

  it("returns different hashes for different inputs", () => {
    expect(quickHash("abc")).not.toBe(quickHash("abd"))
  })

  it("returns an unsigned-decimal string", () => {
    const h = quickHash("anything")
    expect(h).toMatch(/^\d+$/)
  })

  it("handles empty string", () => {
    expect(quickHash("")).toBe("0")
  })
})

describe("detectSiteProfile", () => {
  it.each<[string, string]>([
    ["https://youtube.com/watch?v=abc", "video"],
    ["https://vimeo.com/123", "video"],
    ["https://example.com/docs/getting-started", "docs"],
    ["https://something.readthedocs.io/", "docs"],
    ["https://developer.mozilla.org/", "docs"],
    ["https://example.com/blog/post", "blog"],
    ["https://medium.com/foo", "blog"],
    ["https://writer.substack.com/p/x", "blog"],
    ["https://news.example.com/", "news"],
    ["https://nytimes.com/2024/01/01/", "news"],
    ["https://theguardian.com/", "news"],
    ["https://reddit.com/r/anything", "forum"],
    ["https://discuss.example.com/", "forum"],
    ["https://forum.example.com/", "forum"],
    ["https://random.example.com/page", "general"]
  ])("maps %s -> %s", (url, expected) => {
    expect(detectSiteProfile(url)).toBe(expected)
  })

  it("is case-insensitive", () => {
    expect(detectSiteProfile("https://YouTube.com/watch")).toBe("video")
  })
})

describe("measureReliability", () => {
  it("gives high score to dense word content", () => {
    const content =
      "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua."
    const { reliabilityScore, reliabilitySignals } = measureReliability(content)
    expect(reliabilityScore).toBeGreaterThan(0.7)
    expect(reliabilitySignals.boilerplateRatio).toBe(0)
  })

  it("penalizes boilerplate-heavy text", () => {
    const content =
      "cookie cookie privacy privacy terms terms subscribe subscribe advertisement"
    const { reliabilityScore, reliabilitySignals } = measureReliability(content)
    expect(reliabilitySignals.boilerplateRatio).toBeGreaterThan(0.5)
    expect(reliabilityScore).toBeLessThan(0.9)
  })

  it("penalizes noisy character runs", () => {
    const content = "real words mixed with #### >>>> {{{{ ==== noise"
    const { reliabilitySignals } = measureReliability(content)
    expect(reliabilitySignals.noiseRatio).toBeGreaterThan(0)
  })

  it("rounds signal numbers to three decimals", () => {
    const { reliabilitySignals } = measureReliability("abc def ghi")
    for (const v of Object.values(reliabilitySignals)) {
      // 1.000 stays 1, otherwise at most 3 fractional digits
      const fractional = v.toString().split(".")[1] ?? ""
      expect(fractional.length).toBeLessThanOrEqual(3)
    }
  })

  it("never returns a score outside [0, 1]", () => {
    for (const sample of ["", "x", "#####", "the quick brown fox"]) {
      const { reliabilityScore } = measureReliability(sample)
      expect(reliabilityScore).toBeGreaterThanOrEqual(0)
      expect(reliabilityScore).toBeLessThanOrEqual(1)
    }
  })
})
