import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import type { ChatArtifact } from "@/lib/artifacts"
import { ArtifactPreview, previewSrcDoc } from "../artifact-preview"

describe("ArtifactPreview", () => {
  it("renders a sandboxed iframe for HTML artifacts", () => {
    render(
      <ArtifactPreview
        artifact={{
          id: "html-1",
          kind: "html",
          language: "html",
          title: "HTML artifact 1",
          content: "<section>Hello artifact</section>",
          renderable: true
        }}
      />
    )

    const iframe = screen.getByTitle("HTML artifact 1")
    expect(iframe).toHaveAttribute("sandbox", "")
    expect(iframe).toHaveAttribute(
      "srcDoc",
      expect.stringContaining("Hello artifact")
    )
  })

  it("shows source preview for code artifacts", () => {
    render(
      <ArtifactPreview
        artifact={{
          id: "code-1",
          kind: "code",
          language: "ts",
          title: "ts artifact 1",
          content: "const value = 1",
          renderable: false
        }}
      />
    )

    expect(screen.getByText("const value = 1")).toBeInTheDocument()
  })

  it("shows Mermaid artifacts as source text", () => {
    render(
      <ArtifactPreview
        artifact={{
          id: "mermaid-1",
          kind: "mermaid",
          language: "mermaid",
          title: "Mermaid diagram 1",
          content: "graph TD\n  A --> B",
          renderable: false
        }}
      />
    )

    expect(screen.getByText(/graph TD/)).toBeInTheDocument()
    expect(screen.getByText(/A --> B/)).toBeInTheDocument()
  })
})

describe("previewSrcDoc", () => {
  it("removes default document margin and body padding from HTML previews", () => {
    const artifact: ChatArtifact = {
      id: "html-1",
      kind: "html",
      language: "html",
      title: "HTML artifact 1",
      content:
        "<!doctype html><html><head><style>body{padding:20px}</style></head><body>Hello</body></html>",
      renderable: true
    }

    expect(previewSrcDoc(artifact)).toContain(
      "margin:0!important;padding:0!important"
    )
    expect(previewSrcDoc(artifact)).toContain("Content-Security-Policy")
  })

  it.each([
    [
      "a picture before </head>",
      '<html><head><img src="https://example.test/a"></head></html>'
    ],
    [
      "</head> inside a comment",
      '<!doctype html><html><!-- </head> --><body><img src="https://example.test/a"></body></html>'
    ],
    ["a head of its own", "<head><title>x</title></head><p>x</p>"]
  ])("puts its policy ahead of the model's text: %s", (_name, content) => {
    const doc = previewSrcDoc({
      id: "html-1",
      kind: "html",
      language: "html",
      title: "HTML artifact 1",
      content,
      renderable: true
    })

    expect(doc.endsWith(content)).toBe(true)
    const added = doc.slice(0, -content.length)
    expect(added).toContain("default-src 'none'")
    expect(added).toContain('<base href="about:srcdoc">')
    expect(added).not.toContain("script")
  })

  it("wraps SVG with a restrictive CSP document", () => {
    const artifact: ChatArtifact = {
      id: "svg-1",
      kind: "svg",
      language: "svg",
      title: "SVG artifact 1",
      content: "<svg></svg>",
      renderable: true
    }

    expect(previewSrcDoc(artifact)).toContain("Content-Security-Policy")
    expect(previewSrcDoc(artifact)).toContain("<svg></svg>")
  })
})
