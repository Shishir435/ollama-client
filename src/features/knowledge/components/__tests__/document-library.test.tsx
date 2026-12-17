import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { findDocuments } from "@/lib/knowledge/document-library"
import DocumentLibrary from "../document-library"

const fixtures = vi.hoisted(() => ({
  submit: vi.fn(async (..._args: unknown[]) => ({})),
  failed: vi.fn(async (): Promise<Map<string, string>> => new Map()),
  reindex: vi.fn(async (..._args: unknown[]) => {}),
  outdated: new Set<string>()
}))

const row = (id: string, chunks: number) => ({
  id,
  knowledgeSetId: "set",
  fileName: id + ".txt",
  fileType: "text/plain",
  fileSize: 2048,
  createdAt: 1,
  chunks,
  outdated: fixtures.outdated.has(id)
})

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("dexie", () => ({
  liveQuery: () => ({
    subscribe: ({ next }: { next: (value: unknown) => void }) => {
      queueMicrotask(() =>
        next({
          rows: [
            row("lost", 0),
            row("orphan", 0),
            row("ready", 3),
            row("old", 2),
            row("stale", 4)
          ],
          sets: [{ id: "set", name: "Default" }]
        })
      )
      return { unsubscribe: () => {} }
    }
  })
}))
vi.mock("@/application/ingestion/ingestion-client", () => ({
  IngestionClient: { submitFile: fixtures.submit }
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: (key: unknown) => [
    typeof key === "string" ? "set" : { maxFileSize: 10485760 }
  ]
}))
vi.mock("@/lib/knowledge/document-library", () => ({
  assertIdleFile: vi.fn(async () => {}),
  documentChunkCount: vi.fn(async () => 0),
  documentChunkCounts: vi.fn(async () => new Map()),
  outdatedDocuments: vi.fn(async () => new Set()),
  listFailedIndexing: fixtures.failed,
  PREVIEW_LIMIT: 50000,
  documentPreview: vi.fn(),
  findDocuments: vi.fn(async () => ({ matches: new Map(), complete: true })),
  reindexDocument: fixtures.reindex,
  removeDocument: vi.fn()
}))
vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  knowledgeDb: {},
  ensureDefaultKnowledgeSet: vi.fn(async () => {})
}))
vi.mock("@/lib/embeddings/native/state", () => ({
  readNativeIndexState: vi.fn(async () => ({ mode: "provider" }))
}))
vi.mock("@/protocol/embedding-client", () => ({
  generateEmbedding: vi.fn(async () => ({
    model: "nomic",
    providerId: "ollama",
    embedding: [0, 1]
  }))
}))
vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: vi.fn(async () => [])
}))

describe("DocumentLibrary", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fixtures.outdated.clear()
    vi.mocked(findDocuments).mockResolvedValue({
      matches: new Map(),
      complete: true
    })
    fixtures.failed.mockResolvedValue(new Map([["lost", "Provider down"]]))
  })

  it("keeps an earlier failed upload listed and retries it with a chosen file", async () => {
    const { container } = render(<DocumentLibrary />)
    expect(await screen.findByText("lost.txt")).toBeTruthy()
    expect(screen.getByText("ready.txt")).toBeTruthy()
    /** A passage-less file with no failed run is not a library entry. */
    expect(screen.queryByText("orphan.txt")).toBeNull()

    const picker =
      container.querySelector<HTMLInputElement>("input[type=file]")!
    const click = vi.spyOn(picker, "click").mockImplementation(() => {})
    fireEvent.click(screen.getByRole("button", { name: "smart.retryFile" }))
    expect(click).toHaveBeenCalledOnce()

    const file = new File(["text"], "lost.txt", { type: "text/plain" })
    fireEvent.change(picker, { target: { files: [file] } })
    await waitFor(() => expect(fixtures.submit).toHaveBeenCalledOnce())
    expect(fixtures.submit).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ retryFileId: "lost", knowledgeSetId: "set" })
    )
  })

  it("shows why indexing failed next to the row and labels its actions by file", async () => {
    render(<DocumentLibrary />)
    expect(await screen.findByText("Provider down")).toBeTruthy()
    expect(screen.getByText(/smart.failedRow/)).toBeTruthy()
    expect(
      screen.getAllByRole("button", { name: "smart.previewFile" })
    ).toHaveLength(3)
    expect(
      screen.getAllByRole("button", { name: "smart.removeNamed" })
    ).toBeTruthy()
  })

  it("adds a new file without reusing a cancelled retry", async () => {
    const { container } = render(<DocumentLibrary />)
    await screen.findByText("lost.txt")
    const picker =
      container.querySelector<HTMLInputElement>("input[type=file]")!
    vi.spyOn(picker, "click").mockImplementation(() => {})
    fireEvent.click(screen.getByRole("button", { name: "smart.retryFile" }))
    fireEvent.click(screen.getByRole("button", { name: "smart.addFile" }))
    const file = new File(["text"], "new.txt", { type: "text/plain" })
    fireEvent.change(picker, { target: { files: [file] } })
    await waitFor(() => expect(fixtures.submit).toHaveBeenCalledOnce())
    expect(fixtures.submit.mock.calls[0][1]).toMatchObject({
      retryFileId: undefined
    })
  })

  it("reindexes every outdated document and keeps going after one fails", async () => {
    fixtures.outdated.add("old").add("stale")
    fixtures.reindex.mockRejectedValueOnce(new Error("Storage full"))
    render(<DocumentLibrary />)
    fireEvent.click(
      await screen.findByRole("button", { name: "smart.reindexOutdated" })
    )
    await waitFor(() => expect(fixtures.reindex).toHaveBeenCalledTimes(2))
    expect(fixtures.reindex.mock.calls.map((call) => call[0])).toEqual([
      "old",
      "stale"
    ])
    expect(await screen.findByRole("alert")).toBeTruthy()
  })

  it("says when a search stopped before reading the whole library", async () => {
    vi.mocked(findDocuments).mockResolvedValue({
      matches: new Map([["ready", "match"]]),
      complete: false
    })
    render(<DocumentLibrary />)
    await screen.findByText("ready.txt")
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "term" }
    })
    expect(await screen.findByText("smart.searchLimited")).toBeTruthy()
  })

  it("hides the bulk action when nothing is outdated", async () => {
    render(<DocumentLibrary />)
    await screen.findByText("ready.txt")
    expect(
      screen.queryByRole("button", { name: "smart.reindexOutdated" })
    ).toBeNull()
  })
})
