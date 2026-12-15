import { FileText, Loader2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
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

/** The attached page stays beside the message and joins it only in the request. */
type TemporaryMessage = ChatMessage & { page?: { title: string; text: string } }

const toRequestMessage = ({
  page,
  ...message
}: TemporaryMessage): ChatMessage =>
  page
    ? {
        ...message,
        content: message.content + "\n\n" + page.title + "\n" + page.text
      }
    : message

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
  const [messages, setMessages] = useState<TemporaryMessage[]>([])
  const [confirmClose, setConfirmClose] = useState(false)
  const [input, setInput] = useState("")
  const [page, setPage] =
    useState<Awaited<ReturnType<typeof readTemporaryPage>>>()
  const [pages, setPages] = useState<string[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState<"reading" | "sending">()
  const request = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  /**
   * Block body on purpose: newer Chromium returns a Promise from
   * scrollIntoView, and React calls whatever an effect returns as cleanup.
   */
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" })
  }, [messages])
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
    const prior: TemporaryMessage[] = [
      ...messages,
      {
        id: crypto.randomUUID(),
        role: "user" as const,
        content: input,
        ...(page && { page: { title: page.title, text: page.text } })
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
        prior.map(toRequestMessage),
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
      if (controller.signal.aborted && answer) {
        // Stop keeps what already arrived as the reply.
        setPages(urls)
        setPage(undefined)
        setInput("")
      } else {
        setMessages(messages)
        if (!controller.signal.aborted)
          setError(
            e instanceof LocalPageError
              ? "smart.localHint"
              : isAppError(e) && e.code === "OLC-CONTEXT-TOO-LARGE"
                ? "smart.reduceTemporary"
                : "smart.sendError"
          )
      }
    } finally {
      request.current = null
      setBusy(undefined)
    }
  }
  return (
    <PreviewSheet
      open
      onOpenChange={(open) => {
        if (open) return
        if (messages.length) setConfirmClose(true)
        else {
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
              {message.page && (
                <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                  <FileText className="icon-xs shrink-0" aria-hidden="true" />
                  <span className="truncate">{message.page.title}</span>
                </span>
              )}
            </div>
          ))}
          {busy === "sending" &&
            messages[messages.length - 1]?.role === "user" && (
              <output className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="icon-xs animate-spin" aria-hidden="true" />
                {t("smart.waiting")}
              </output>
            )}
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
                ) ? (
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => (page ? setPage(undefined) : void attach())}>
                    {t(page ? "smart.detach" : "smart.attachLocal")}
                  </Button>
                ) : (
                  <p className="self-center text-xs text-muted-foreground">
                    {t("smart.attachRemote")}
                  </p>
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
      <ConfirmActionDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        title={t("smart.closeTemporary")}
        description={t("smart.closeTemporaryHint")}
        confirmLabel={t("common.close")}
        destructive
        onConfirm={() => {
          request.current?.abort()
          onClose()
        }}
      />
    </PreviewSheet>
  )
}
