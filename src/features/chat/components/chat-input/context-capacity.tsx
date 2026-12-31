import { useEffect, useEffectEvent, useId, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useTabChoice } from "@/features/chat/hooks/use-tab-choice"
import { useSelectedModelCapabilities } from "@/features/model/hooks/use-selected-model-capabilities"
import { useToolTokenEstimate } from "@/features/model/hooks/use-tool-token-estimate"
import {
  chatSessionStore,
  useChatSessionStore
} from "@/features/sessions/stores/chat-session-store"
import { useOpenTabs } from "@/features/tabs/hooks/use-open-tab"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { useWorkspace } from "@/features/workspaces/store"
import { useSetting } from "@/hooks/use-setting"
import { useToast } from "@/hooks/use-toast"
import { browser, openOptionsInTab } from "@/lib/browser-api"
import { cn } from "@/lib/class-names"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { toDataUrl } from "@/lib/image-utils"
import {
  getStoredModelConfig,
  resolveModelConfig
} from "@/lib/model-config-utils"
import { autoContextCap, resolveEffectiveContext } from "@/lib/model-context"
import { matchesToolPermissionIntent } from "@/lib/optional-permission-intent"
import {
  parsePerSiteProfileSettings,
  resolveGroundedOnlyModeForUrls
} from "@/lib/per-site-profiles"
import {
  IMAGE_TOKENS,
  messageTokens,
  outputReserve,
  paddedInput,
  textTokens
} from "@/lib/prompt-budget"
import { SETTINGS } from "@/lib/storage/settings"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatMessage, ImageAttachment } from "@/types"
import { useChatActivity } from "../../hooks/use-chat-activity"
import { compactBranch } from "../../lib/compact-conversation"
import { pageCharLimit } from "../../lib/page-limit"
import { withSelectionContext } from "../../lib/selection-context"
import {
  chatInputStore,
  useChatInputStore,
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

/** Browser-data tools join the send only when the draft asks for them. */
const intentToolTokens = (
  priced: Record<string, number> | undefined,
  draft: string
) =>
  Object.entries(priced ?? {}).reduce(
    (sum, [name, tokens]) =>
      matchesToolPermissionIntent(name, draft) ? sum + tokens : sum,
    0
  )

const NO_MESSAGES: ChatMessage[] = []

const colors = [
  "bg-primary",
  "bg-feature-1",
  "bg-feature-2",
  "bg-feature-3",
  "bg-feature-4",
  "bg-muted-foreground"
]
export default function ContextCapacity(props: Props) {
  const sessionId = useChatSessionStore((s) => s.currentSessionId)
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
  const tooltipId = useId()
  const [open, setOpen] = useState(false)
  const [summary, setSummary] = useState("")
  const [busy, setBusy] = useState(false)
  const { isLoading, isStreaming } = useLoadStream()
  const here = useChatActivity()
  const { modelRef, capabilities, isResolving } = useSelectedModelCapabilities()
  const [configs] = useSetting(SETTINGS.MODEL_CONFIGS)
  const { input, stagedSummaryPage: page } = useChatInput()
  const { items, remove } = useSelectionContext()
  const { selectedTabIds } = useSelectedTabs()
  const chooseTabs = useTabChoice()
  const sessionId = useChatSessionStore((s) => s.currentSessionId)
  const systemPrompt = useChatSessionStore(
    (s) => s.sessions.find((row) => row.id === s.currentSessionId)?.systemPrompt
  )
  /**
   * The answer being written joins the count when it is finished; reading it
   * here would redraw the panel, and recount the chat, with its every word.
   */
  const answering = here.isLoading || here.isStreaming
  const messages = useChatSessionStore(
    useShallow((s) => {
      const loaded =
        s.sessions.find((row) => row.id === s.currentSessionId)?.messages ??
        NO_MESSAGES
      return answering && loaded.at(-1)?.role === "assistant"
        ? loaded.slice(0, -1)
        : loaded
    })
  )
  const disabledConnectors = useChatSessionStore(
    (s) =>
      s.sessions.find((row) => row.id === s.currentSessionId)
        ?.disabledConnectorIds
  )
  const workspace = useWorkspace()
  const config = resolveModelConfig(
    getStoredModelConfig(configs, modelRef?.modelId ?? "", modelRef?.providerId)
  )
  const capacity = resolveEffectiveContext({
    configured: config.num_ctx,
    reported: capabilities?.contextLength,
    cap: autoContextCap(modelRef?.providerId)
  })
  const [knowledgeOn] = useChatContextSwitch("knowledge")
  const [memoryEnabled] = useSetting(SETTINGS.MEMORY_ENABLED)
  const [groundedSetting] = useSetting(SETTINGS.GROUNDED_ONLY_MODE)
  const [perSiteProfiles] = useSetting(SETTINGS.PER_SITE_PROFILES)
  const { tabs: openTabs } = useOpenTabs(tabsOn)
  /** Same rule a send applies: the selected pages' site rules win. */
  const groundedOnlyMode = resolveGroundedOnlyModeForUrls(
    selectedTabIds.flatMap((id) => {
      const url = openTabs.find((tab) => String(tab.id) === id)?.url
      return url ? [url] : []
    }),
    parsePerSiteProfileSettings(perSiteProfiles).profiles ?? [],
    Boolean(groundedSetting)
  )
  /** With nothing staged, a send searches the files already in the chat. */
  const scopedFileIds = useMemo(() => {
    const staged = files.flatMap((file) =>
      file.result ? [file.result.metadata.fileId ?? ""] : []
    )
    const inChat = messages.flatMap((message) =>
      (message.attachments ?? []).map((file) => file.fileId)
    )
    return (staged.length ? staged : [...new Set(inChat)]).slice(0, 100)
  }, [files, messages])
  const toolEstimate = useToolTokenEstimate(
    modelRef?.modelId,
    modelRef?.providerId,
    sessionId ?? undefined,
    /**
     * Output settings change the reserve the worker reports; the knowledge
     * switch and memory change which retrieval tools it offers.
     */
    JSON.stringify([
      workspace?.id,
      disabledConnectors,
      config.num_predict,
      config.reasoning_effort,
      knowledgeOn,
      memoryEnabled
    ]),
    { files: scopedFileIds, groundedOnlyMode }
  )
  const reserve =
    toolEstimate?.outputReserve ?? outputReserve(capacity, config.num_predict)
  const resolving =
    isResolving && !config.num_ctx && !capabilities?.contextLength
  const reserveDominates = reserve * 2 >= capacity
  const omitted = useChatInputStore((s) => s.omittedImages)
  const history = useMemo(
    () =>
      messages.reduce((sum, message) => {
        if (message.metrics?.permissionNotice) return sum
        const skipped =
          message.images?.filter((image) => omitted?.includes(image.imageId))
            .length ?? 0
        return (
          sum +
          messageTokens(message, {
            providerId: modelRef?.providerId,
            model: modelRef?.modelId
          }) -
          skipped * IMAGE_TOKENS
        )
      }, 0),
    [messages, omitted, modelRef?.providerId, modelRef?.modelId]
  )
  const savedFiles = open
    ? messages.flatMap((message) => message.attachments ?? [])
    : undefined
  const savedImages = open
    ? messages.flatMap((message) => message.images ?? [])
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
        drop: () => chooseTabs(selectedTabIds.filter((key) => key !== id))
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
      chooseTabs,
      t,
      tabs
    ]
  )
  const [maxTabChars] = useSetting(SETTINGS.MAX_TAB_CONTEXT_CHARS)
  const [maxRagChars] = useSetting(SETTINGS.MAX_RAG_CONTEXT_CHARS)
  /**
   * Pages share one limit, however long they are: past it a question gets
   * passages, and a summary reads the page over several requests.
   */
  const pages = useMemo(() => {
    const texts = [
      page?.content,
      ...(tabsOn ? selectedTabIds : [])
        .filter((id) => id !== page?.id)
        .map((id) => tabs[Number(id)]?.html)
    ]
    return textTokens(
      texts
        .filter(Boolean)
        .join("\n")
        .slice(0, pageCharLimit(maxTabChars, maxRagChars))
    )
  }, [page, selectedTabIds, tabs, tabsOn, maxTabChars, maxRagChars])
  const fileTokens = useMemo(
    () => files.reduce((sum, f) => sum + textTokens(f.result?.text ?? ""), 0),
    [files]
  )
  const toolTokens =
    (toolEstimate?.toolTokens ?? 0) +
    intentToolTokens(toolEstimate?.intentToolTokens, input)
  const allCounts = {
    history,
    draft: textTokens(withSelectionContext(input, items)),
    tabs: pages,
    files: fileTokens + (autoScreenshot ? 1 : images.length) * IMAGE_TOKENS,
    instructions:
      154 +
      toolTokens +
      textTokens(workspace?.instructions ?? "") +
      textTokens(systemPrompt || config.system || ""),
    output: reserve
  }
  const inputTokens =
    Object.values(allCounts).reduce((a, b) => a + b, 0) - reserve
  /** The send rule: tools are left out when they alone do not fit. */
  const toolsOmitted =
    paddedInput(inputTokens) + reserve > capacity &&
    paddedInput(inputTokens - toolTokens) + reserve <= capacity
  const omittedTokens = toolsOmitted ? toolTokens : 0
  const counts = {
    ...allCounts,
    instructions: allCounts.instructions - omittedTokens
  }
  const used = paddedInput(inputTokens - omittedTokens) + reserve
  const percent = Math.ceil((100 * used) / capacity)
  const compact = async () => {
    if (!sessionId) return
    setBusy(true)
    try {
      const result = await compactBranch(
        sessionId,
        messages,
        Math.max(60, Math.min(1800, Math.floor((capacity - reserve) * 0.4)))
      )
      if (sessionId === chatSessionStore.getState().currentSessionId) {
        if (result) setSummary(result)
        else toast({ title: t("smart.compactEmpty") })
      }
    } catch {
      toast({ title: t("smart.compactError"), variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }
  const compactNow = useEffectEvent(() => {
    chatInputStore.setState({ compactRequested: undefined })
    setOpen(true)
    void compact()
  })
  useEffect(() => {
    const unsubscribe = chatInputStore.subscribe((state) => {
      if (state.compactRequested) compactNow()
    })
    /** This panel loads late: announce a request made before it listened again. */
    if (chatInputStore.getState().compactRequested)
      chatInputStore.setState({ compactRequested: true })
    return unsubscribe
  }, [])
  const start = async () => {
    if (
      !sessionId ||
      sessionId !== chatSessionStore.getState().currentSessionId
    )
      return
    setBusy(true)
    try {
      /** A summary is as private as the chat it was made from. */
      const { createSession, createTemporarySession } =
        chatSessionStore.getState()
      const id = await (isTemporaryChatId(sessionId)
        ? createTemporarySession()
        : createSession())
      if (id === sessionId) return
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
  const label = t("smart.capacity")
  const usage = resolving
    ? t("smart.resolving")
    : percent > 100
      ? t("smart.over")
      : "≈ " + percent + "%"
  const tokens = resolving
    ? t("smart.resolving")
    : t("smart.tokens", {
        used: used.toLocaleString(),
        capacity: capacity.toLocaleString()
      })
  const warn = !resolving && percent >= 90
  const advice = t(reserveDominates ? "smart.reduceOutput" : "smart.reduce")
  const tone = resolving
    ? "text-muted-foreground"
    : percent > 100
      ? "text-status-danger-text"
      : percent >= 90
        ? "text-status-warning-text"
        : "text-app-primary"
  const breakdown = (
    <ContextBreakdown counts={counts} limit={Math.max(capacity, used)} />
  )
  return (
    <>
      <TooltipActionButton
        tooltipDisabled={open}
        tooltipId={tooltipId}
        tooltipSideOffset={7}
        tooltipAlign="end"
        type="button"
        variant="ghost"
        size="icon"
        className="gap-1 @md:w-auto @md:px-1.5"
        label={label + " " + usage}
        aria-haspopup="dialog"
        aria-describedby={tooltipId}
        onClick={() => setOpen(true)}
        icon={
          <>
            <svg
              viewBox="0 0 20 20"
              className={cn("icon-md", tone)}
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5">
              <circle
                cx="10"
                cy="10"
                r="8"
                className="text-muted-foreground/30"
              />
              <circle
                cx="10"
                cy="10"
                r="8"
                pathLength="100"
                transform="rotate(-90 10 10)"
                strokeDasharray="100"
                strokeDashoffset={
                  100 - (resolving ? 0 : Math.min(100, percent))
                }
                className="motion-safe:transition-[stroke-dashoffset]"
              />
              {!resolving && percent > 100 && (
                <path
                  d="M10 6v5m0 3v.1"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              )}
            </svg>
            {!resolving && (
              <span className="hidden text-xs tabular-nums @md:inline">
                {percent}%
              </span>
            )}
          </>
        }
        tooltipClassName="block w-64 max-h-[min(80vh,var(--available-height))] overflow-y-auto rounded-panel border bg-popover p-3 text-popover-foreground shadow-lg [&>[data-slot=tooltip-arrow]]:hidden"
        tooltip={
          <>
            <div className="flex items-center justify-between gap-2 font-medium">
              <span>{label}</span>
              <span className={cn("tabular-nums", tone)}>{usage}</span>
            </div>
            <p className="mb-3 mt-0.5 text-muted-foreground">{tokens}</p>
            {breakdown}
            {warn && <p className="mt-2 text-status-warning-text">{advice}</p>}
          </>
        }
      />
      {open && (
        <PreviewSheet
          open
          onOpenChange={(next) => {
            setOpen(next)
            setSummary("")
          }}
          title={label}
          meta={tokens}>
          <div className="space-y-4 p-4 text-sm">
            {breakdown}
            <p className="text-xs text-muted-foreground">
              {t("smart.estimate")}
            </p>
            {warn && (
              <output className="text-xs text-status-warning-text">
                {advice}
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
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("smart.detachNamed", { name: a.name })}
                      onClick={a.drop}>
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

/** Both views use the same reserved output and padded input estimates. */
function ContextBreakdown({
  counts,
  limit
}: {
  counts: Record<string, number>
  limit: number
}) {
  const { t } = useTranslation()
  const segments = Object.entries(counts).map(([key, count], i) => ({
    key,
    color: colors[i],
    value: key === "output" ? count : paddedInput(count)
  }))
  return (
    <div className="space-y-2">
      <div
        className="flex h-1.5 overflow-hidden rounded-full bg-muted"
        aria-hidden="true">
        {segments.map(({ key, color, value }) => (
          <span
            key={key}
            className={color}
            style={{ width: (value / limit) * 100 + "%" }}
          />
        ))}
      </div>
      <dl className="space-y-1.5">
        {segments.map(({ key, color, value }) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-2">
              <span className={cn("size-2 shrink-0 rounded-full", color)} />
              {t("smart." + key)}
            </dt>
            <dd className="tabular-nums">{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
