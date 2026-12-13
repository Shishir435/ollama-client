import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { useWorkspace } from "@/features/workspaces/store"
import { isAppError } from "@/lib/error-utils"
import type { ChatMessage } from "@/types"
import {
  acceptsLocalPages,
  LocalPageError,
  readTemporaryPage,
  streamTemporary
} from "../lib/temporary-chat"
import { PreviewSheet } from "./preview-sheet"

export default function TemporaryChat({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const workspace = useWorkspace()
  const {
    selectedModel,
    selectedProviderId,
    selectedProviderBaseUrl,
    selectedProviderKnown
  } = useProviderModels()
  // Pin the destination once provider settings have hydrated. It must never
  // follow a model change made elsewhere in the middle of a private chat.
  const [pinned, setTarget] = useState<{
    modelId: string
    providerId: string
    baseUrl: string
  }>()
  const target =
    pinned ??
    (selectedModel && selectedProviderKnown
      ? {
          modelId: selectedModel,
          providerId: selectedProviderId,
          baseUrl: selectedProviderBaseUrl
        }
      : undefined)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState("")
  const [page, setPage] =
    useState<Awaited<ReturnType<typeof readTemporaryPage>>>()
  const [pages, setPages] = useState<string[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState<"reading" | "sending">()
  const request = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(
    () => end.current?.scrollIntoView?.({ block: "nearest" }),
    [messages]
  )
  const attach = async () => {
    setTarget(target)
    setBusy("reading")
    setError("")
    try {
      setPage(await readTemporaryPage())
    } catch {
      setError("smart.readError")
    } finally {
      setBusy(undefined)
    }
  }
  const send = async () => {
    if (!input.trim() || busy || request.current || !target) return
    const controller = new AbortController()
    request.current = controller
    const prior = [
      ...messages,
      {
        id: crypto.randomUUID(),
        role: "user" as const,
        content: page ? input + "\n\n" + page.title + "\n" + page.text : input
      }
    ]
    const urls = page ? [...pages, page.url] : pages
    setError("")
    setTarget(target)
    setBusy("sending")
    setMessages(prior)
    const id = crypto.randomUUID()
    let answer = ""
    try {
      await streamTemporary(
        target,
        prior,
        urls,
        controller.signal,
        (delta) => {
          answer += delta
          setMessages([...prior, { id, role: "assistant", content: answer }])
        },
        workspace?.localOnly
      )
      controller.signal.throwIfAborted()
      if (!answer) throw new Error()
      setPages(urls)
      setPage(undefined)
      setInput("")
    } catch (e) {
      setMessages(messages)
      if (!controller.signal.aborted)
        setError(
          e instanceof LocalPageError
            ? "smart.localHint"
            : isAppError(e) && e.code === "OLC-CONTEXT-TOO-LARGE"
              ? "smart.reduce"
              : "smart.sendError"
        )
    } finally {
      request.current = null
      setBusy(undefined)
    }
  }
  return (
    <PreviewSheet
      open
      onOpenChange={(open) => {
        if (!open) {
          request.current?.abort()
          onClose()
        }
      }}
      title={t("smart.private")}
      meta={target?.modelId}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="space-y-4 overflow-auto p-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("smart.privateHint")}
          </p>
          {messages.map((message) => (
            <div
              key={message.id}
              data-message-body={message.role}
              className={
                "whitespace-pre-wrap leading-relaxed wrap-anywhere " +
                (message.role === "user"
                  ? "ml-auto w-fit max-w-[92%] rounded-message bg-surface-message px-3 py-2"
                  : "")
              }>
              {message.content}
            </div>
          ))}
          <div ref={end} />
        </div>
        <div className="mt-auto space-y-2 border-t p-3">
          {error && (
            <p role="alert" className="text-xs text-status-warning-text">
              {t(error)}
            </p>
          )}
          {!target ? (
            <p className="text-sm">{t("selection_button.panel.no_model")}</p>
          ) : (
            <>
              {page && (
                <details className="text-xs">
                  <summary className="cursor-pointer truncate">
                    {page.title}
                  </summary>
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap">
                    {page.text}
                  </pre>
                </details>
              )}
              <Textarea
                aria-label={t("smart.private")}
                placeholder={t("chat.input.placeholder")}
                value={input}
                disabled={!!busy}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") e.stopPropagation()
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="flex flex-wrap justify-between gap-2">
                {acceptsLocalPages(
                  { id: target.providerId, baseUrl: target.baseUrl },
                  target.modelId
                ) && (
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => (page ? setPage(undefined) : void attach())}>
                    {t(page ? "smart.detach" : "smart.attachLocal")}
                  </Button>
                )}
                <Button
                  className="ml-auto"
                  disabled={busy ? busy === "reading" : !input.trim()}
                  onClick={() =>
                    busy ? request.current?.abort() : void send()
                  }>
                  {t(busy === "sending" ? "smart.stop" : "smart.send")}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </PreviewSheet>
  )
}
