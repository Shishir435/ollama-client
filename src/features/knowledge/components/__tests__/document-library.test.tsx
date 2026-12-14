import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import DocumentLibrary from "../document-library"

const fixtures = vi.hoisted(() => ({
  submit: vi.fn(async (..._args: unknown[]) => ({})),
  failed: vi.fn(async (): Promise<string[]> => [])
}))

const row = (id: string, chunks: number) => ({
  id,
  knowledgeSetId: "set",
  fileName: id + ".txt",
  fileType: "text/plain",
  fileSize: 2048,
  createdAt: 1,
  chunks
})

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("dexie", () => ({
  liveQuery: () => ({
    subscribe: ({ next }: { next: (value: unknown) => void }) => {
      queueMicrotask(() =>
        next({
          rows: [row("lost", 0), row("orphan", 0), row("ready", 3)],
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
  documentPreview: vi.fn(),
  findDocuments: vi.fn(async () => new Map()),
  reindexDocument: vi.fn(),
  removeDocument: vi.fn()
}))
vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  knowledgeDb: {},
  ensureDefaultKnowledgeSet: vi.fn(async () => {})
}))
vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: vi.fn(async () => []),
  listFailedIndexingFileIds: fixtures.failed
}))

describe("DocumentLibrary", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fixtures.failed.mockResolvedValue(["lost"])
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
    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )
    expect(click).toHaveBeenCalledOnce()

    const file = new File(["text"], "lost.txt", { type: "text/plain" })
    fireEvent.change(picker, { target: { files: [file] } })
    await waitFor(() => expect(fixtures.submit).toHaveBeenCalledOnce())
    expect(fixtures.submit).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ retryFileId: "lost", knowledgeSetId: "set" })
    )
  })

  it("adds a new file without reusing a cancelled retry", async () => {
    const { container } = render(<DocumentLibrary />)
    await screen.findByText("lost.txt")
    const picker =
      container.querySelector<HTMLInputElement>("input[type=file]")!
    vi.spyOn(picker, "click").mockImplementation(() => {})
    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )
    fireEvent.click(screen.getByRole("button", { name: "smart.addFile" }))
    const file = new File(["text"], "new.txt", { type: "text/plain" })
    fireEvent.change(picker, { target: { files: [file] } })
    await waitFor(() => expect(fixtures.submit).toHaveBeenCalledOnce())
    expect(fixtures.submit.mock.calls[0][1]).toMatchObject({
      retryFileId: undefined
    })
  })
})
