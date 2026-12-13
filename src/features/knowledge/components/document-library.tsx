import { liveQuery } from "dexie"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  IngestionClient,
  IngestionFailureError
} from "@/application/ingestion/ingestion-client"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { validateFileForUpload } from "@/features/file-upload/hooks/file-upload-pipeline"
import { useSetting } from "@/hooks/use-setting"
import { vectorDb } from "@/lib/embeddings/db"
import {
  assertIdleFile,
  documentPreview,
  findDocuments,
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

type Row = KnowledgeFileRecord & { chunks: number }
const readLibrary = async () => {
  const files = await knowledgeDb.knowledgeFiles
    .orderBy("createdAt")
    .reverse()
    .toArray()
  const rows = await Promise.all(
    files.map(async (file) => ({
      ...file,
      chunks: await vectorDb.vectors
        .where("metadata.fileId")
        .equals(file.id)
        .count()
    }))
  )
  return { rows, sets: await knowledgeDb.knowledgeSets.toArray() }
}

export default function DocumentLibrary() {
  const { t } = useTranslation()
  const [active] = useSetting(KNOWLEDGE_SETTINGS.ACTIVE_SET)
  const [config] = useSetting(SETTINGS.FILE_UPLOAD_CONFIG)
  const [data, setData] = useState<Awaited<ReturnType<typeof readLibrary>>>()
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState("")
  const [matches, setMatches] = useState(new Map<string, string>())
  const [preview, setPreview] = useState<{ id: string; text: string }>()
  const [removing, setRemoving] = useState<Row>()
  const [task, setTask] = useState("")
  const [error, setError] = useState("")
  const [fileName, setFileName] = useState("")
  const [retry, setRetry] = useState<Row>()
  const picker = useRef<HTMLInputElement>(null)
  // Progress updates can arrive once per chunk. Only poll the ingestion
  // ledger when the set of documents or the task state changes.
  const working = Boolean(task)
  const documents = data?.rows.map((row) => row.id).join(",")
  useEffect(() => {
    void ensureDefaultKnowledgeSet().catch(() => setError("smart.failed"))
    const sub = liveQuery(readLibrary).subscribe({
      next: setData,
      error: () => setError("smart.failed")
    })
    return () => sub.unsubscribe()
  }, [])
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      const runs = await listIncompleteIngestionRuns()
      if (disposed) return
      setPending(new Set(runs.map((run) => run.fileId)))
      if (runs.length)
        timer = setTimeout(
          () => void refresh().catch(() => setError("smart.failed")),
          1000
        )
    }
    void refresh().catch(() => setError("smart.failed"))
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
            if (!controller.signal.aborted) setMatches(next)
          })
          .catch(() => setError("smart.failed")),
      200
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, data])
  const run = async (name: string, work: () => Promise<void>) => {
    setError("")
    setTask(name)
    try {
      await work()
    } catch {
      setError("smart.failed")
    } finally {
      setTask("")
    }
  }
  const upload = async (file: File) => {
    setFileName(file.name)
    const invalid = validateFileForUpload(file, config.maxFileSize)
    if (invalid) {
      setError("file_upload.errors." + invalid.reason)
      return
    }
    if (
      retry &&
      (file.name !== retry.fileName || file.size !== retry.fileSize)
    ) {
      setError("smart.sameFile")
      return
    }
    await run(file.name, async () => {
      if (retry) {
        await assertIdleFile(retry.id)
        if (
          await vectorDb.vectors
            .where("metadata.fileId")
            .equals(retry.id)
            .count()
        )
          throw new Error("Already indexed")
      }
      try {
        await IngestionClient.submitFile(file, {
          autoEmbed: true,
          knowledgeSetId: retry?.knowledgeSetId ?? active,
          retryFileId: retry?.id,
          onStatus: (job) =>
            setTask(
              file.name +
                " · " +
                (job.phase === "embedding"
                  ? t("smart.indexing")
                  : t("smart.reading"))
            ),
          onIndexing: (state) => {
            if (state === "failed") setError("smart.failed")
          }
        })
      } catch (error) {
        // A parse failure rolls back registration. Keep the previous failed
        // entry so choosing a damaged file never loses the recovery action.
        if (
          retry &&
          error instanceof IngestionFailureError &&
          !(await knowledgeDb.knowledgeFiles.get(retry.id)) &&
          (await knowledgeDb.knowledgeSets.get(retry.knowledgeSetId))
        ) {
          const { chunks: _, ...record } = retry
          await knowledgeDb.knowledgeFiles.add(record)
        }
        throw error
      }
    })
  }
  const rows =
    data?.rows.filter(
      (file) =>
        file.fileName
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()) || matches.has(file.id)
    ) ?? []
  const setName = (id: string) =>
    data?.sets.find((s) => s.id === id)?.name ?? id
  return (
    <section
      data-settings-focus="true"
      data-settings-focus-id="document-library"
      className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("smart.library")}</h2>
        <Button
          disabled={!!task || !data}
          onClick={() => {
            setRetry(undefined)
            picker.current?.click()
          }}>
          {t("smart.addFile")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("smart.libraryHint", { set: setName(active) })}
      </p>
      <Input
        type="search"
        aria-label={t("smart.search")}
        placeholder={t("smart.search")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <input
        hidden
        type="file"
        ref={picker}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ""
          if (file) void upload(file)
        }}
      />
      {task && <output className="block text-xs wrap-anywhere">{task}</output>}
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {t(error, {
            name: fileName,
            max: Math.round(config.maxFileSize / 1048576)
          })}
        </p>
      )}
      {data && !rows.length && (
        <p className="py-3 text-center text-sm text-muted-foreground">
          {t(query ? "smart.noResults" : "smart.noFiles")}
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
                      : t("smart.unindexed")}
                </p>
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
                        onClick={() =>
                          void run(row.fileName, async () =>
                            setPreview(
                              preview?.id === row.id
                                ? undefined
                                : {
                                    id: row.id,
                                    text: await documentPreview(row.id)
                                  }
                            )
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
                        onClick={() =>
                          void run(row.fileName, () =>
                            reindexDocument(row.id, (done, total) =>
                              setTask(
                                row.fileName + " · " + done + " / " + total
                              )
                            )
                          )
                        }>
                        {t("smart.reindex")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!task}
                      onClick={() => {
                        setRetry(row)
                        picker.current?.click()
                      }}>
                      {t("smart.retry")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!!task}
                    onClick={() => setRemoving(row)}>
                    {t("smart.remove")}
                  </Button>
                </>
              )}
            </div>
            {query && matches.has(row.id) && (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {matches.get(row.id)}
              </p>
            )}
            {preview?.id === row.id && (
              <pre className="max-h-48 overflow-auto rounded-panel bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
                {preview.text}
              </pre>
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
            await run(removing.fileName, () => removeDocument(removing.id))
          setRemoving(undefined)
          setPreview(undefined)
        }}
      />
    </section>
  )
}
