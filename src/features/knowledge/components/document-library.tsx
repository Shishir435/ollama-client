import { liveQuery } from "dexie"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { IngestionClient } from "@/application/ingestion/ingestion-client"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { validateFileForUpload } from "@/features/file-upload/hooks/file-upload-pipeline"
import { useSetting } from "@/hooks/use-setting"
import { readNativeIndexState } from "@/lib/embeddings/native/state"
import {
  assertIdleFile,
  documentChunkCount,
  documentChunkCounts,
  documentPreview,
  type EmbeddingSpace,
  findDocuments,
  listFailedIndexing,
  outdatedDocuments,
  PREVIEW_LIMIT,
  reindexDocument,
  removeDocument
} from "@/lib/knowledge/document-library"
import {
  knowledgeDb,
  ensureDefaultKnowledgeSet,
  type KnowledgeFileRecord
} from "@/lib/knowledge/knowledge-sets"
import { listIncompleteIngestionRuns } from "@/lib/repositories/ingestion-runs"
import { KNOWLEDGE_SETTINGS } from "@/lib/storage/knowledge-settings"
import { SETTINGS } from "@/lib/storage/settings"
import { generateEmbedding } from "@/protocol/embedding-client"

type Row = KnowledgeFileRecord & { chunks: number; outdated: boolean }
const readLibrary = async (space?: EmbeddingSpace) => {
  const files = await knowledgeDb.knowledgeFiles
    .orderBy("createdAt")
    .reverse()
    .toArray()
  const counts = await documentChunkCounts()
  const outdated = await outdatedDocuments(
    files.filter((file) => counts.get(file.id)).map((file) => file.id),
    space
  )
  const rows: Row[] = files.map((file) => ({
    ...file,
    chunks: counts.get(file.id) ?? 0,
    outdated: outdated.has(file.id)
  }))
  return {
    rows,
    sets: await knowledgeDb.knowledgeSets.toArray(),
    indexMode: (await readNativeIndexState().catch(() => undefined))?.mode
  }
}

/**
 * The model retrieval embeds with depends on the chat model, provider
 * availability and the bundled index, so ask the background for one vector
 * of a fixed word, the way a search would. No user text is sent. When the
 * probe fails, the newest stored vector stands in.
 */
const probeEmbeddingSpace = async (): Promise<EmbeddingSpace | undefined> => {
  const result = await generateEmbedding("library").catch(() => undefined)
  if (!result || "error" in result) return undefined
  return {
    embeddingModel: result.model,
    embeddingProviderId: result.providerId,
    embeddingDim: result.embedding.length
  }
}

const KNOWN_ERRORS: Record<string, string> = {
  "Indexing in progress": "smart.errBusy",
  "Already indexed": "smart.errIndexed",
  "Document changed": "smart.errChanged",
  "Index is changing": "smart.errIndexChanging",
  "Storage full": "smart.errStorage",
  "Missing document": "smart.errMissing",
  "Embedding selection changed": "smart.errEmbeddingChanged"
}
const errorKey = (error: unknown) =>
  (error instanceof Error && KNOWN_ERRORS[error.message]) || "smart.failed"

export default function DocumentLibrary({
  knowledgeSetId
}: {
  knowledgeSetId?: string
}) {
  const { t } = useTranslation()
  const [deviceSet] = useSetting(KNOWLEDGE_SETTINGS.ACTIVE_SET)
  const active = knowledgeSetId ?? deviceSet
  const [config] = useSetting(SETTINGS.FILE_UPLOAD_CONFIG)
  const [embeddingConfig] = useSetting(SETTINGS.EMBEDDING_CONFIG)
  const [embeddingModel] = useSetting(SETTINGS.EMBEDDING_SELECTED_MODEL)
  const [chatModel] = useSetting(SETTINGS.SELECTED_MODEL_REF)
  const [space, setSpace] = useState<EmbeddingSpace>()
  const [data, setData] = useState<Awaited<ReturnType<typeof readLibrary>>>()
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState("")
  const [search, setSearch] = useState({
    matches: new Map<string, string>(),
    complete: true
  })
  const { matches } = search
  const [preview, setPreview] = useState<{ id: string; text: string }>()
  const [removing, setRemoving] = useState<Row>()
  const [task, setTask] = useState("")
  const [error, setError] = useState("")
  const [rowErrors, setRowErrors] = useState(new Map<string, string>())
  const [reasons, setReasons] = useState(new Map<string, string>())
  const [progress, setProgress] = useState<{ done: number; total: number }>()
  const [fileName, setFileName] = useState("")
  /**
   * Retry reuses the upload while this view still holds it. Otherwise the
   * picker asks for the file again and keeps the saved entry's id.
   */
  const [failedUploads, setFailedUploads] = useState(new Map<string, File>())
  const [failed, setFailed] = useState(new Map<string, string>())
  const picker = useRef<HTMLInputElement>(null)
  const lifetime = useRef(new AbortController())
  const retrying = useRef<Row>(undefined)
  // Progress updates can arrive once per chunk. Only poll the ingestion
  // ledger when the set of documents or the task state changes.
  const working = Boolean(task)
  const documents = data?.rows.map((row) => row.id).join(",")
  useEffect(() => {
    lifetime.current = new AbortController()
    const controller = lifetime.current
    return () => controller.abort()
  }, [])
  useEffect(() => {
    void ensureDefaultKnowledgeSet().catch(() => setError("smart.failed"))
  }, [])
  useEffect(() => {
    const sub = liveQuery(() => readLibrary(space)).subscribe({
      next: setData,
      error: () => setError("smart.failed")
    })
    return () => sub.unsubscribe()
  }, [space])
  /**
   * Probe again whenever a setting that picks the embedding route changes.
   * With nothing indexed nothing can be outdated, so no model is contacted.
   */
  const route = data?.rows.some((row) => row.chunks > 0)
    ? JSON.stringify([
        embeddingConfig,
        embeddingModel,
        chatModel,
        data.indexMode
      ])
    : ""
  useEffect(() => {
    if (!route) return
    let disposed = false
    void probeEmbeddingSpace().then((next) => {
      if (!disposed) setSpace(next)
    })
    return () => {
      disposed = true
    }
  }, [route])
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      const [incomplete, failures] = await Promise.all([
        listIncompleteIngestionRuns(),
        listFailedIndexing()
      ])
      const runs = incomplete.filter((run) => run.autoEmbed)
      if (disposed) return
      setPending(new Set(runs.map((run) => run.fileId)))
      setFailed(failures)
      if (runs.length)
        timer = setTimeout(
          () =>
            void refresh().catch(() => {
              if (!disposed) setError("smart.failed")
            }),
          1000
        )
    }
    void refresh().catch(() => {
      if (!disposed) setError("smart.failed")
    })
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [documents, working])
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(
      () =>
        void findDocuments(query, controller.signal)
          .then((next) => {
            if (!controller.signal.aborted) setSearch(next)
          })
          .catch(() => {
            if (!controller.signal.aborted) setError("smart.failed")
          }),
      200
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, data])
  const run = async (
    name: string,
    work: () => Promise<void>,
    rowId?: string
  ) => {
    const gone = () => lifetime.current.signal.aborted
    setError("")
    setRowErrors((previous) => {
      if (!rowId || !previous.has(rowId)) return previous
      const next = new Map(previous)
      next.delete(rowId)
      return next
    })
    setTask(name)
    try {
      await work()
    } catch (caught) {
      if (gone()) return
      const key = errorKey(caught)
      if (rowId) setRowErrors((previous) => new Map(previous).set(rowId, key))
      else setError(key)
    } finally {
      if (!gone()) {
        setTask("")
        setProgress(undefined)
      }
    }
  }
  const clearFailed = (id: string) =>
    setFailedUploads((previous) => {
      if (!previous.has(id)) return previous
      const next = new Map(previous)
      next.delete(id)
      return next
    })
  const upload = async (file: File, retry?: Row) => {
    setFileName(file.name)
    const invalid = validateFileForUpload(file, config.maxFileSize)
    if (invalid) {
      setError("file_upload.errors." + invalid.reason)
      return
    }
    await run(
      file.name,
      async () => {
        if (retry) {
          await assertIdleFile(retry.id)
          if (await documentChunkCount(retry.id))
            throw new Error("Already indexed")
          clearFailed(retry.id)
        }
        let id: string | undefined
        await IngestionClient.submitFile(file, {
          autoEmbed: true,
          signal: lifetime.current.signal,
          knowledgeSetId: retry?.knowledgeSetId ?? active,
          retryFileId: retry?.id,
          onStatus: (job) => {
            id = job.fileId
            setTask(
              file.name +
                " · " +
                (job.phase === "embedding"
                  ? t("smart.indexing")
                  : t("smart.reading"))
            )
          },
          onIndexing: (state, failure) => {
            if (state !== "failed" || lifetime.current.signal.aborted) return
            const fileId = id
            if (!fileId) return setError("smart.failed")
            setFailedUploads((previous) => new Map(previous).set(fileId, file))
            setReasons((previous) =>
              new Map(previous).set(fileId, failure ?? "")
            )
          }
        })
      },
      retry?.id
    )
  }
  const available =
    data?.rows.filter(
      (file) =>
        (!knowledgeSetId || file.knowledgeSetId === knowledgeSetId) &&
        (file.chunks > 0 ||
          pending.has(file.id) ||
          failed.has(file.id) ||
          failedUploads.has(file.id))
    ) ?? []
  const term = query.trim().toLocaleLowerCase()
  const rows = available.filter(
    (file) =>
      file.fileName.toLocaleLowerCase().includes(term) || matches.has(file.id)
  )
  const setName = (id: string) =>
    data?.sets.find((s) => s.id === id)?.name ?? id
  const outdatedRows = available.filter(
    (row) => row.outdated && row.chunks > 0 && !pending.has(row.id)
  )
  const reindexRow = (row: Row, label = row.fileName) =>
    reindexDocument(
      row.id,
      (done, total) => {
        setProgress({ done, total })
        setTask(label + " · " + Math.round((done / total) * 100) + "%")
      },
      lifetime.current.signal
    )
  /** One failed document is marked on its row; the rest still reindex. */
  const reindexOutdated = (targets: Row[]) =>
    run(t("smart.reindexOutdated", { count: targets.length }), async () => {
      for (const [index, row] of targets.entries()) {
        if (lifetime.current.signal.aborted) return
        try {
          await reindexRow(
            row,
            `${index + 1}/${targets.length} · ${row.fileName}`
          )
        } catch (caught) {
          if (lifetime.current.signal.aborted) return
          setRowErrors((previous) =>
            new Map(previous).set(row.id, errorKey(caught))
          )
        }
      }
    })
  return (
    <section
      data-settings-focus="true"
      data-settings-focus-id="document-library"
      className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("smart.library")}</h2>
        <div className="flex flex-wrap gap-2">
          {outdatedRows.length > 0 && (
            <Button
              variant="outline"
              disabled={!!task}
              onClick={() => void reindexOutdated(outdatedRows)}>
              {t("smart.reindexOutdated", { count: outdatedRows.length })}
            </Button>
          )}
          <Button
            disabled={!!task || !data}
            onClick={() => {
              retrying.current = undefined
              picker.current?.click()
            }}>
            {t("smart.addFile")}
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("smart.libraryHint", { set: setName(active) })}
      </p>
      {available.length > 0 && (
        <Input
          type="search"
          aria-label={t("smart.search")}
          placeholder={t("smart.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <input
        hidden
        type="file"
        ref={picker}
        onChange={(e) => {
          const file = e.target.files?.[0]
          const retry = retrying.current
          retrying.current = undefined
          e.target.value = ""
          if (file) void upload(file, retry)
        }}
      />
      {task && (
        <output className="block space-y-1 text-xs wrap-anywhere">
          <span className="block">{task}</span>
          {progress && (
            <progress
              className="w-full"
              aria-label={task}
              value={progress.done}
              max={progress.total}
            />
          )}
        </output>
      )}
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {t(error, {
            name: fileName,
            max: Math.round(config.maxFileSize / 1048576)
          })}
        </p>
      )}
      {term && !search.complete && (
        <p className="text-xs text-muted-foreground">
          {t("smart.searchLimited")}
        </p>
      )}
      {data && !rows.length && (
        <p className="py-3 text-center text-sm text-muted-foreground">
          {t(available.length ? "smart.noResults" : "smart.noFiles")}
        </p>
      )}
      <ul className="max-h-96 divide-y overflow-auto">
        {rows.map((row) => (
          <li key={row.id} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium wrap-anywhere">
                  {row.fileName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {setName(row.knowledgeSetId)} ·{" "}
                  {Math.ceil(row.fileSize / 1024)} KB ·{" "}
                  {pending.has(row.id)
                    ? [t("smart.indexing"), row.chunks].join(" · ")
                    : row.chunks
                      ? t("smart.chunks", { total: row.chunks })
                      : failed.has(row.id) || failedUploads.has(row.id)
                        ? t("smart.failedRow")
                        : t("smart.unindexed")}
                  {!pending.has(row.id) && row.chunks > 0 && row.outdated && (
                    <>
                      {" · "}
                      <span className="text-status-warning-text">
                        {t("smart.outdated")}
                      </span>
                    </>
                  )}
                </p>
                {!pending.has(row.id) &&
                  row.chunks === 0 &&
                  (failed.get(row.id) || reasons.get(row.id)) && (
                    <p className="text-xs text-muted-foreground wrap-anywhere">
                      {(failed.get(row.id) || reasons.get(row.id))?.slice(
                        0,
                        160
                      )}
                    </p>
                  )}
              </div>
              {pending.has(row.id) ? (
                <progress className="w-20" aria-label={t("smart.indexing")} />
              ) : (
                <>
                  {row.chunks > 0 ? (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!!task}
                        aria-expanded={preview?.id === row.id}
                        aria-label={t(
                          preview?.id === row.id
                            ? "smart.hideFile"
                            : "smart.previewFile",
                          { name: row.fileName }
                        )}
                        onClick={() =>
                          void run(
                            row.fileName,
                            async () =>
                              setPreview(
                                preview?.id === row.id
                                  ? undefined
                                  : {
                                      id: row.id,
                                      text: await documentPreview(row.id)
                                    }
                              ),
                            row.id
                          )
                        }>
                        {t(
                          preview?.id === row.id
                            ? "smart.hide"
                            : "smart.preview"
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!task}
                        aria-label={t("smart.reindexFile", {
                          name: row.fileName
                        })}
                        onClick={() =>
                          void run(row.fileName, () => reindexRow(row), row.id)
                        }>
                        {t("smart.reindex")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!task}
                      aria-label={t("smart.retryFile", { name: row.fileName })}
                      onClick={() => {
                        const file = failedUploads.get(row.id)
                        if (file) return void upload(file, row)
                        retrying.current = row
                        picker.current?.click()
                      }}>
                      {t("common.actions.retry")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!!task}
                    aria-label={t("smart.removeNamed", { name: row.fileName })}
                    onClick={() => setRemoving(row)}>
                    {t("smart.remove")}
                  </Button>
                </>
              )}
            </div>
            {rowErrors.has(row.id) && (
              <p role="alert" className="text-xs text-status-danger-text">
                {t(rowErrors.get(row.id) ?? "smart.failed", {
                  name: row.fileName
                })}
              </p>
            )}
            {query && matches.has(row.id) && (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {matches.get(row.id)}
              </p>
            )}
            {preview?.id === row.id && (
              <>
                <pre className="max-h-48 overflow-auto rounded-panel bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
                  {preview.text}
                </pre>
                {preview.text.length >= PREVIEW_LIMIT && (
                  <p className="text-xs text-muted-foreground">
                    {t("smart.previewTruncated", {
                      limit: PREVIEW_LIMIT.toLocaleString()
                    })}
                  </p>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      <ConfirmActionDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined)
        }}
        title={t("smart.removeFile", { name: removing?.fileName })}
        description={t("smart.keepChat")}
        destructive
        confirmLabel={t("smart.remove")}
        onConfirm={async () => {
          if (removing)
            await run(
              removing.fileName,
              async () => {
                await removeDocument(removing.id)
                clearFailed(removing.id)
                if (available.length === 1) setQuery("")
              },
              removing.id
            )
          setRemoving(undefined)
          setPreview(undefined)
        }}
      />
    </section>
  )
}
