import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { LocalPageError } from "@/features/chat/lib/temporary-chat"
import {
  generateNotes,
  readVideo,
  seekVideo,
  VideoError,
  type VideoSource
} from "@/features/chat/lib/video-reader"
import {
  answerParts,
  exportNotes,
  finishNote,
  selectRange,
  stamp,
  type Cue,
  type VideoNote
} from "@/features/chat/lib/video-transcript"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"
import { useWorkspace } from "@/features/workspaces/store"
import { downloadFile } from "@/lib/exporters/utils"

export default function VideoNotes({ source }: { source: VideoSource }) {
  const workspace = useWorkspace()
  const { currentSessionId } = useChatSessions(false)
  const workspaceId = workspace?.id ?? ""
  const localOnly = workspace?.localOnly ?? false
  return (
    <Reader
      key={JSON.stringify([
        source.url,
        currentSessionId,
        workspaceId,
        localOnly
      ])}
      source={{
        ...source,
        sessionId: currentSessionId,
        workspaceId,
        localOnly
      }}
    />
  )
}

function Reader({ source }: { source: Parameters<typeof readVideo>[0] }) {
  const { t, i18n } = useTranslation()
  const {
    selectedModel,
    selectedProviderId,
    selectedProviderBaseUrl,
    selectedProviderKnown
  } = useProviderModels()
  const [attempt, retry] = useState(0)
  const [cues, setCues] = useState<Cue[]>([])
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [start, setStart] = useState("")
  const [end, setEnd] = useState("")
  const [question, setQuestion] = useState("")
  const [notes, setNotes] = useState<VideoNote[]>([])
  const [draft, setDraft] = useState<VideoNote>()
  const [showNotes, setShowNotes] = useState(false)
  const [limit, setLimit] = useState(50)
  const request = useRef<AbortController | null>(null)
  const [initial] = useState(source)
  useEffect(() => {
    const controller = new AbortController()
    readVideo(initial, controller.signal)
      .then((lines) => {
        if (!lines.length)
          throw new VideoError("tabs.read_issue.transcript_failed")
        if (!controller.signal.aborted) setCues(lines)
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof VideoError ? e.message : "smart.readError")
      })
    return () => {
      controller.abort()
      request.current?.abort()
    }
  }, [initial, attempt])

  const timed = cues.some((cue) => cue.seconds !== null)
  const range = useMemo(() => selectRange(cues, start, end), [cues, start, end])
  const matches = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    return query
      ? (range?.filter((cue) => cue.text.toLocaleLowerCase().includes(query)) ??
          [])
      : (range ?? [])
  }, [range, search])

  const seek = async (seconds: number) => {
    setError("")
    try {
      await seekVideo(source, seconds)
    } catch (e) {
      setError(e instanceof VideoError ? e.message : "media.seekError")
    }
  }
  const timeButton = (seconds: number) => (
    <button
      type="button"
      className="shrink-0 rounded-control font-medium text-app-primary tabular-nums hover:underline"
      aria-label={t("media.seek", { time: stamp(seconds) })}
      onClick={() => void seek(seconds)}>
      {stamp(seconds)}
    </button>
  )

  const ready = Boolean(
    range?.length && selectedModel && selectedProviderKnown && !draft
  )
  const generate = async (ask: string) => {
    if (!ready || !range || request.current || !selectedModel) return
    const controller = new AbortController()
    request.current = controller
    const times = new Set(
      range.flatMap((cue) => (cue.seconds === null ? [] : [cue.seconds]))
    )
    const title = ask || t("media.summary")
    const note = { id: crypto.randomUUID(), title, times, answer: "" }
    setDraft(note)
    setError("")
    setShowNotes(true)
    try {
      const answer = await generateNotes(
        source,
        {
          modelId: selectedModel,
          providerId: selectedProviderId,
          baseUrl: selectedProviderBaseUrl
        },
        range,
        ask,
        i18n.language,
        controller.signal,
        (answer) => setDraft({ ...note, answer })
      )
      controller.signal.throwIfAborted()
      const result = finishNote({ ...note, answer })
      setNotes((previous) => [result, ...previous])
      if (ask) setQuestion("")
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof VideoError
            ? e.message
            : e instanceof LocalPageError
              ? "workspaces.choose"
              : "smart.sendError"
        )
      if (!notes.length) setShowNotes(false)
    } finally {
      request.current = null
      setDraft(undefined)
    }
  }

  if (!cues.length)
    return error ? (
      <div className="grid gap-2 text-xs">
        <p role="alert">{t(error)}</p>
        <Button
          variant="outline"
          onClick={() => {
            setError("")
            retry((a) => a + 1)
          }}>
          {t("common.actions.retry")}
        </Button>
      </div>
    ) : (
      <output>{t("common.loading")}</output>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 pb-2 text-xs">
      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant={!showNotes ? "secondary" : "ghost"}
          aria-pressed={!showNotes}
          onClick={() => setShowNotes(false)}>
          {t("media.transcript")}
        </Button>
        <Button
          size="sm"
          variant={showNotes ? "secondary" : "ghost"}
          disabled={!notes.length && !draft}
          aria-pressed={showNotes}
          onClick={() => setShowNotes(true)}>
          {t("media.title")} · {notes.length}
        </Button>
      </div>
      {timed && (
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1">
            {t("media.from")}
            <Input
              placeholder="0:00"
              value={start}
              disabled={!!draft}
              onChange={(e) => {
                setStart(e.target.value)
                setShowNotes(false)
                setLimit(50)
              }}
            />
          </label>
          <label className="grid gap-1">
            {t("media.to")}
            <Input
              placeholder={t("media.end")}
              value={end}
              disabled={!!draft}
              onChange={(e) => {
                setEnd(e.target.value)
                setShowNotes(false)
                setLimit(50)
              }}
            />
          </label>
        </div>
      )}
      {!showNotes && (
        <Input
          type="search"
          aria-label={t("media.search")}
          placeholder={t("media.search")}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setLimit(50)
          }}
        />
      )}
      {!range ? (
        <output>{t("media.invalid")}</output>
      ) : !range.length ? (
        <output>{t("media.empty")}</output>
      ) : null}
      {showNotes ? (
        <div
          key="notes"
          className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain">
          {(draft ? [draft, ...notes] : notes).map((note) => {
            const first = note.times.values().next().value
            return (
              <article
                key={note.id}
                className="space-y-1 py-2 leading-relaxed wrap-anywhere">
                <h3 className="font-medium">
                  {first !== undefined && timeButton(first)} {note.title}
                </h3>
                <p className="whitespace-pre-wrap">
                  {note.answer ? (
                    answerParts(note).map(({ text, seconds, position }) =>
                      seconds === null ? (
                        text
                      ) : (
                        <span key={position}>{timeButton(seconds)}</span>
                      )
                    )
                  ) : (
                    <output>{t("common.loading")}</output>
                  )}
                </p>
              </article>
            )
          })}
        </div>
      ) : (
        <div
          key="transcript"
          className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain">
          {range?.length && !matches.length ? (
            <output>{t("tabs.select.no_matches", { query: search })}</output>
          ) : null}
          {matches.slice(0, limit).map(({ seconds, text, lineNumber }) => (
            <p
              key={lineNumber}
              className="flex items-start gap-2 py-2 leading-relaxed wrap-anywhere">
              {seconds !== null && timeButton(seconds)}
              {text}
            </p>
          ))}
          {limit < matches.length && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLimit(limit + 50)}>
              {t("media.more")}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-status-warning-text">
          {t(error)}
        </p>
      )}
      <div className="grid gap-2 border-t pt-2">
        {showNotes && notes.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              downloadFile(
                new Blob(
                  [exportNotes(source.title, source.url, [...notes].reverse())],
                  { type: "text/markdown;charset=utf-8" }
                ),
                "video-notes.md"
              )
            }>
            {t("media.export")}
          </Button>
        )}
        <p className="text-2xs text-muted-foreground wrap-anywhere">
          {selectedModel && selectedProviderKnown
            ? t("media.hint", { model: selectedModel })
            : t("smart.sendError")}
        </p>
        {draft ? (
          <Button variant="outline" onClick={() => request.current?.abort()}>
            {t("smart.stop")}
          </Button>
        ) : (
          <>
            <Button
              className="h-auto min-h-7 whitespace-normal"
              variant="secondary"
              disabled={!ready}
              onClick={() => void generate("")}>
              {t("media.summary")}
            </Button>
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault()
                if (question.trim()) void generate(question.trim())
              }}>
              <Input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={t("media.question")}
                aria-label={t("media.question")}
              />
              <Button type="submit" disabled={!ready || !question.trim()}>
                {t("smart.send")}
              </Button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
