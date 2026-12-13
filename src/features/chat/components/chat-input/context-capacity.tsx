import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useSelectedModelCapabilities } from "@/features/model/hooks/use-selected-model-capabilities"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { useSetting } from "@/hooks/use-setting"
import { useToast } from "@/hooks/use-toast"
import { browser, openOptionsInTab } from "@/lib/browser-api"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { toDataUrl } from "@/lib/image-utils"
import {
  getStoredModelConfig,
  resolveModelConfig
} from "@/lib/model-config-utils"
import { autoContextCap, resolveEffectiveContext } from "@/lib/model-context"
import {
  IMAGE_TOKENS,
  messageTokens,
  outputReserve,
  paddedInput,
  textTokens
} from "@/lib/prompt-budget"
import { SETTINGS } from "@/lib/storage/settings"
import type { ImageAttachment } from "@/types"
import { compactBranch } from "../../lib/compact-conversation"
import { withSelectionContext } from "../../lib/selection-context"
import {
  chatInputStore,
  selectComposerDraft,
  useChatInput
} from "../../stores/chat-input-store"
import { useLoadStream } from "../../stores/load-stream-store"
import { useSelectionContext } from "../../stores/selection-context-store"
import { FileAttachmentDisplay } from "../file-attachment-display"
import { MessageImageDisplay } from "../message-image-display"
import { PreviewSheet } from "../preview-sheet"

interface Props {
  autoScreenshot: boolean
  files: FileProcessingState[]
  images: ImageAttachment[]
  removeFile: (file: File) => void
  removeImage: (id: string) => void
  tabs: Record<number, { title: string; html: string } | undefined>
  tabsOn: boolean
}

const colors = [
  "bg-primary",
  "bg-feature-1",
  "bg-feature-2",
  "bg-feature-3",
  "bg-feature-4",
  "bg-muted-foreground"
]
export default function ContextCapacity(props: Props) {
  const sessionId = chatSessionStore((s) => s.currentSessionId)
  return <CapacityPanel key={sessionId} {...props} />
}

function CapacityPanel({
  autoScreenshot,
  files,
  images,
  removeFile,
  removeImage,
  tabs,
  tabsOn
}: Props) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [summary, setSummary] = useState("")
  const [busy, setBusy] = useState(false)
  const { isLoading, isStreaming } = useLoadStream()
  const { modelRef, capabilities } = useSelectedModelCapabilities()
  const [configs] = useSetting(SETTINGS.MODEL_CONFIGS)
  const { input, stagedSummaryPage: page } = useChatInput()
  const { items, remove } = useSelectionContext()
  const { selectedTabIds, setSelectedTabIds } = useSelectedTabs()
  const session = chatSessionStore((s) =>
    s.sessions.find((row) => row.id === s.currentSessionId)
  )
  const config = resolveModelConfig(
    getStoredModelConfig(configs, modelRef?.modelId ?? "", modelRef?.providerId)
  )
  const capacity = resolveEffectiveContext({
    configured: config.num_ctx,
    reported: capabilities?.contextLength,
    cap: autoContextCap(modelRef?.providerId)
  })
  const reserve = outputReserve(capacity, config.num_predict)
  const omitted = chatInputStore((s) => s.omittedImages)
  const history = useMemo(
    () =>
      session?.messages?.reduce((sum, message) => {
        if (message.metrics?.permissionNotice) return sum
        const skipped =
          message.images?.filter((image) => omitted?.includes(image.imageId))
            .length ?? 0
        return sum + messageTokens(message) - skipped * IMAGE_TOKENS
      }, 0) ?? 0,
    [session?.messages, omitted]
  )
  const savedFiles = open
    ? session?.messages?.flatMap((message) => message.attachments ?? [])
    : undefined
  const savedImages = open
    ? session?.messages?.flatMap((message) => message.images ?? [])
    : undefined
  const attachments = useMemo<
    Array<{
      id: string
      name: string
      text: string
      drop: () => void
      image?: ImageAttachment
    }>
  >(
    () => [
      ...(page
        ? [
            {
              id: "page",
              name: page.title,
              text: page.content,
              drop: () =>
                chatInputStore.setState({ stagedSummaryPage: undefined })
            }
          ]
        : []),
      ...items.map((i) => ({
        id: "selection-" + i.id,
        name: i.title || t("smart.selection"),
        text: i.text,
        drop: () => remove(i.id)
      })),
      ...selectedTabIds.map((id) => ({
        id: "tab-" + id,
        name: tabs[Number(id)]?.title || t("smart.tabs"),
        text: tabs[Number(id)]?.html ?? "",
        drop: () =>
          setSelectedTabIds(selectedTabIds.filter((key) => key !== id))
      })),
      ...files.map((f) => ({
        id:
          "file-" +
          (f.result?.metadata.fileId ??
            [f.file.name, f.file.size, f.file.lastModified].join("-")),
        name: f.file.name,
        text: f.result?.text || f.error || "",
        drop: () => removeFile(f.file)
      })),
      ...images.map((image) => ({
        id: "image-" + image.imageId,
        name: image.fileName,
        text: "",
        image,
        drop: () => removeImage(image.imageId)
      }))
    ],
    [
      files,
      images,
      items,
      page,
      remove,
      removeFile,
      removeImage,
      selectedTabIds,
      setSelectedTabIds,
      t,
      tabs
    ]
  )
  const pages = useMemo(
    () =>
      textTokens(page?.content ?? "") +
      (tabsOn
        ? selectedTabIds.reduce(
            (sum, id) =>
              sum +
              (page?.id === id ? 0 : textTokens(tabs[Number(id)]?.html ?? "")),
            0
          )
        : 0),
    [page, selectedTabIds, tabs, tabsOn]
  )
  const fileTokens = useMemo(
    () => files.reduce((sum, f) => sum + textTokens(f.result?.text ?? ""), 0),
    [files]
  )
  const counts = {
    history,
    draft: textTokens(withSelectionContext(input, items)),
    tabs: pages,
    files: fileTokens + (autoScreenshot ? 1 : images.length) * IMAGE_TOKENS,
    instructions:
      154 + textTokens(session?.systemPrompt || config.system || ""),
    output: reserve
  }
  const used =
    paddedInput(Object.values(counts).reduce((a, b) => a + b, 0) - reserve) +
    reserve
  const percent = Math.ceil((100 * used) / capacity)
  const compact = async () => {
    if (!session) return
    setBusy(true)
    try {
      const result = await compactBranch(
        session.id,
        session.messages ?? [],
        Math.max(60, Math.min(1800, Math.floor((capacity - reserve) * 0.4)))
      )
      if (session.id === chatSessionStore.getState().currentSessionId && result)
        setSummary(result)
    } catch {
      toast({ title: t("smart.compactError"), variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }
  const start = async () => {
    if (!session || session.id !== chatSessionStore.getState().currentSessionId)
      return
    setBusy(true)
    try {
      const id = await chatSessionStore.getState().createSession()
      if (id !== chatSessionStore.getState().currentSessionId) return
      selectComposerDraft(id, true)
      chatInputStore
        .getState()
        .setInput(t("smart.continue") + "\n" + summary + "\n\n" + input)
      chatInputStore.getState().requestFocus()
      setSummary("")
      setOpen(false)
    } catch {
      toast({ title: t("smart.compactError"), variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }
  if (!modelRef && !attachments.length) return null
  return (
    <>
      <button
        type="button"
        className={
          "flex w-full items-center gap-2 rounded-control px-2 py-1 text-xs tabular-nums hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-focus " +
          (percent >= 90 ? "text-status-warning-text" : "text-muted-foreground")
        }
        onClick={() => setOpen(true)}>
        <span>{t("smart.capacity")}</span>
        <span className="h-1 min-w-6 flex-1 overflow-hidden rounded-full bg-muted">
          <span
            className="block h-full rounded-full bg-current"
            style={{ width: Math.min(100, percent) + "%" }}
          />
        </span>
        <span>{percent > 100 ? t("smart.over") : "≈ " + percent + "%"}</span>
      </button>
      {open && (
        <PreviewSheet
          open
          onOpenChange={(next) => {
            setOpen(next)
            setSummary("")
          }}
          title={t("smart.capacity")}
          meta={t("smart.tokens", {
            used: used.toLocaleString(),
            capacity: capacity.toLocaleString()
          })}>
          <div className="space-y-4 p-4 text-sm">
            <div className="flex h-2 overflow-hidden rounded-full bg-muted">
              {Object.entries(counts).map(([key, n], i) => (
                <span
                  key={key}
                  className={colors[i]}
                  style={{
                    width:
                      ((key === "output" ? n : paddedInput(n)) /
                        Math.max(used, capacity)) *
                        100 +
                      "%"
                  }}
                />
              ))}
            </div>
            <dl>
              {Object.entries(counts).map(([key, n], i) => (
                <div key={key} className="flex items-center gap-2 py-1">
                  <span className={"size-2 rounded-full " + colors[i]} />
                  <dt className="flex-1">{t("smart." + key)}</dt>
                  <dd className="tabular-nums">
                    {(key === "output" ? n : paddedInput(n)).toLocaleString()}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted-foreground">
              {t("smart.estimate")}
            </p>
            {percent >= 90 && (
              <output className="text-xs text-status-warning-text">
                {t("smart.reduce")}
              </output>
            )}
            {history > 0 && (
              <div className="space-y-2">
                <Button
                  variant="outline"
                  disabled={busy || isLoading || isStreaming}
                  onClick={() => void compact()}>
                  {t("smart.compact")}
                </Button>
                {summary && (
                  <>
                    <p className="text-xs text-muted-foreground">
                      {t("smart.compactHint")}
                    </p>
                    <Textarea
                      className="min-h-32 max-h-60"
                      aria-label={t("smart.compact")}
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                    />
                    <Button
                      disabled={busy || !summary.trim()}
                      onClick={() => void start()}>
                      {t("smart.newChat")}
                    </Button>
                  </>
                )}
              </div>
            )}
            {savedImages?.length || savedFiles?.length ? (
              <div className="space-y-2 border-t pt-3">
                <h3 className="text-sm font-medium">{t("smart.history")}</h3>
                {savedFiles?.length ? (
                  <>
                    <FileAttachmentDisplay attachments={savedFiles} />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void openOptionsInTab(
                          browser.runtime.getURL("options.html") +
                            "?tab=knowledge&focus=document-library"
                        )
                      }>
                      {t("smart.library")}
                    </Button>
                  </>
                ) : null}
                {savedImages?.map((image) => (
                  <div key={image.imageId} className="flex items-center gap-3">
                    <MessageImageDisplay images={[image]} />
                    <label className="flex min-w-0 items-center gap-2 text-xs wrap-anywhere">
                      <input
                        type="checkbox"
                        checked={!omitted?.includes(image.imageId)}
                        onChange={(e) =>
                          chatInputStore.setState({
                            omittedImages: e.target.checked
                              ? omitted?.filter((id) => id !== image.imageId)
                              : [...(omitted ?? []), image.imageId]
                          })
                        }
                      />
                      {t("smart.includeNext", { name: image.fileName })}
                    </label>
                  </div>
                ))}
              </div>
            ) : null}
            {attachments.length > 0 && (
              <div className="divide-y border-t">
                {attachments.map((a) => (
                  <div className="py-2" key={a.id}>
                    <details>
                      <summary className="cursor-pointer wrap-anywhere">
                        {a.name}
                      </summary>
                      {a.image ? (
                        <img
                          alt={a.name}
                          className="max-h-60 max-w-full"
                          src={toDataUrl(a.image.mimeType, a.image.base64)}
                        />
                      ) : (
                        <pre className="max-h-52 overflow-auto whitespace-pre-wrap text-xs wrap-anywhere">
                          {a.text}
                        </pre>
                      )}
                    </details>
                    <Button variant="ghost" size="sm" onClick={a.drop}>
                      {t("smart.detach")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </PreviewSheet>
      )}
    </>
  )
}
