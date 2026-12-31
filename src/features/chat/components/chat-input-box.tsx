import {
  lazy,
  memo,
  Suspense,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"
import { useTranslation } from "react-i18next"
import { ComposerShell } from "@/components/layout/composer-shell"
import { Textarea } from "@/components/ui/textarea"
import { StorageFullNotice } from "@/features/chat/components/storage-full-notice"
import {
  useChatActivity,
  useRefuseWhileAnsweringElsewhere
} from "@/features/chat/hooks/use-chat-activity"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useChatInputAttachments } from "@/features/chat/hooks/use-chat-input-attachments"
import { useSelectionHandoff } from "@/features/chat/hooks/use-selection-handoff"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"
import { rereadSummaryPage } from "@/features/chat/lib/summary-page"
import {
  chatInputStore,
  useChatInput,
  useComposerUi
} from "@/features/chat/stores/chat-input-store"
import { useSelectionContext } from "@/features/chat/stores/selection-context-store"
import { FilePickerInput } from "@/features/file-upload/components/file-upload-button"
import {
  SLASH_MENU_ID,
  SlashPromptMenu,
  slashOptionId
} from "@/features/prompt/components/slash-prompt-menu"
import { usePromptTemplateResolution } from "@/features/prompt/hooks/use-prompt-template-resolution"
import { usePromptTemplates } from "@/features/prompt/hooks/use-prompt-templates"
import { buildPromptTemplateVariableContext } from "@/features/prompt/lib/prompt-template-context"
import {
  filterSlashTemplates,
  findSlashQuery,
  insertSlashTemplate
} from "@/features/prompt/lib/slash-command"
import { useTabContents } from "@/features/tabs/hooks/use-tab-contents"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { useAutoResizeTextarea } from "@/hooks/use-auto-resize-textarea"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"
import { useSetting } from "@/hooks/use-setting"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/class-names"
import type { ProcessedFile } from "@/lib/file-processors/types"
import { runThen } from "@/lib/run-then"
import { SETTINGS } from "@/lib/storage/settings"
import type { ImageAttachment, PromptTemplate } from "@/types"
import { ChatInputDragOverlay } from "./chat-input/chat-input-drag-overlay"
import { ChatInputToolbar } from "./chat-input/chat-input-toolbar"
import {
  fileListFromFiles,
  splitDropFiles
} from "./chat-input/drop-file-policy"
import { PageCutNotice } from "./chat-input/page-cut-notice"
import { SelectedTabChips } from "./chat-input/selected-tab-chips"
import { StagedAttachmentChips } from "./chat-input/staged-attachment-chips"
import { SelectionContextChips } from "./selection-context-chips"
import { SendOrStopButton } from "./send-or-stop-button"

const ContextCapacity = lazy(() => import("./chat-input/context-capacity"))
const SearchLanguageNotice = lazy(() => import("./search-language-notice"))
const WebSearchProviderNotice = lazy(
  () => import("@/features/web-search/components/web-search-provider-notice")
)
const PromptSelectorSheet = lazy(async () => ({
  default: (await import("@/features/prompt/components/prompt-selector-sheet"))
    .PromptSelectorSheet
}))

/** Memoized: the chat above it redraws while an answer streams in. */
export const ChatInputBox = memo(function ChatInputBox({
  filePickerRef,
  contextTriggerRef,
  onSend,
  stopGeneration
}: {
  filePickerRef?: Ref<HTMLInputElement>
  contextTriggerRef?: Ref<HTMLButtonElement>
  onSend: (
    customInput?: string,
    customModel?: string,
    files?: ProcessedFile[],
    images?: ImageAttachment[],
    onUserMessagePersisted?: () => void
  ) => void
  stopGeneration: () => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { input, setInput, stagedSummaryPage, readingPage } = useChatInput()
  const {
    promptLibraryOpen,
    focused,
    focusRequest,
    setPromptLibraryOpen,
    setFocused
  } = useComposerUi()
  const { isLoading } = useChatActivity()
  const refuseWhileAnsweringElsewhere = useRefuseWhileAnsweringElsewhere()
  const { selectedTabIds } = useSelectedTabs()
  const { items: selectionContext } = useSelectionContext()
  const { loadingIds, tabContents } = useTabContents()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = textareaRef.current
    /** A remount keeps the draft, so the caret goes after it, where typing left it. */
    field?.setSelectionRange(field.value.length, field.value.length)
    field?.focus()
  }, [])
  useEffect(() => {
    if (focusRequest > 0) textareaRef.current?.focus()
  }, [focusRequest])
  const [selectionRange, setSelectionRange] = useState<{
    start: number | null
    end: number | null
  }>({ start: null, end: null })
  const sendingRef = useRef(false)
  const [isDragging, setIsDragging] = useState(false)
  const [showSessionMetrics, setShowSessionMetrics] =
    useSessionMetricsPreference()

  const {
    processFiles,
    processingStates,
    readyStates,
    successfulFiles,
    pendingFiles,
    failedFiles,
    clearProcessingState,
    releaseProcessingState,
    clearAllProcessingStates,
    images,
    handleImageFiles,
    captureScreenshot,
    captureScreenshotAttachment,
    visionUnsupported,
    removeImage,
    clearImages
  } = useChatInputAttachments()
  const pendingFileCount = pendingFiles.length
  const failedFileCount = failedFiles.length

  const [autoScreenshotOnVision] = useSetting(
    SETTINGS.AUTO_SCREENSHOT_ON_VISION
  )

  const [useRAG, setUseRAG] = useChatContextSwitch("knowledge")

  const [tabAccess, setTabAccess] = useChatContextSwitch("tabs")

  useKeyboardShortcuts({
    focusInput: (e) => {
      e.preventDefault()
      textareaRef.current?.focus()
    },
    stopGeneration: (e) => {
      e.preventDefault()
      stopGeneration()
    },
    toggleRAG: (e) => {
      e.preventDefault()
      void setUseRAG(!useRAG)
    },
    toggleTabs: (e) => {
      e.preventDefault()
      void setTabAccess(!tabAccess)
    },
    toggleSessionMetrics: (e) => {
      e.preventDefault()
      setShowSessionMetrics(!showSessionMetrics)
    }
  })

  useAutoResizeTextarea(textareaRef, input)

  const updateSelection = () => {
    if (textareaRef.current) {
      const start = textareaRef.current.selectionStart
      const end = textareaRef.current.selectionEnd
      setSelectionRange((current) =>
        current.start === start && current.end === end
          ? current
          : { start, end }
      )
    }
  }

  const variableContext = useMemo(
    () =>
      buildPromptTemplateVariableContext({
        input,
        selectionStart: selectionRange.start,
        selectionEnd: selectionRange.end,
        selectedTabIds,
        tabContents
      }),
    [input, selectionRange, selectedTabIds, tabContents]
  )
  const { resolveTemplatePrompt } = usePromptTemplateResolution(variableContext)
  const slash = findSlashQuery(input, selectionRange.start)
  const [searchHint] = useSetting(SETTINGS.WEB_SEARCH_PROVIDER_HINT)
  const [languageHint] = useSetting(SETTINGS.SEARCH_LANGUAGE_HINT)
  const [slashDismissedAt, setSlashDismissedAt] = useState<number | null>(null)
  const [slashCursor, setSlashCursor] = useState({ key: "", index: 0 })
  const slashQuery = slash?.query ?? null
  /** Read templates only once `/` is typed: opening the panel must not touch the template store. */
  const {
    templates,
    isLoading: templatesLoading,
    incrementUsageCount
  } = usePromptTemplates({ enabled: slashQuery !== null })
  const pageTexts = useMemo(
    () => [
      ...(stagedSummaryPage ? [stagedSummaryPage.content] : []),
      ...(tabAccess
        ? selectedTabIds
            .filter((id) => id !== stagedSummaryPage?.id)
            .map((id) => tabContents[Number(id)]?.html ?? "")
        : [])
    ],
    [stagedSummaryPage, selectedTabIds, tabContents, tabAccess]
  )
  const slashMatches = useMemo(
    () =>
      slashQuery === null ? [] : filterSlashTemplates(templates, slashQuery),
    [templates, slashQuery]
  )
  const slashOpen =
    slash !== null &&
    slash.start !== slashDismissedAt &&
    slashMatches.length > 0 &&
    !promptLibraryOpen
  /** The highlighted row restarts at the top whenever the typed filter changes. */
  const slashKey = slash ? `${slash.start}:${slash.query}` : ""
  const activeSlashIndex = Math.min(
    slashCursor.key === slashKey ? slashCursor.index : 0,
    Math.max(slashMatches.length - 1, 0)
  )
  const setSlashActive = (index: number) =>
    setSlashCursor({ key: slashKey, index })

  const applySlashTemplate = async (template: PromptTemplate | undefined) => {
    if (!template || !slash) return
    const token = slash
    const sessionId = chatInputStore.getState().draftSessionId
    const prompt = await resolveTemplatePrompt(template)
    /** The clipboard read can outlast keystrokes; replace only the token as it was chosen. */
    const { input: latest, draftSessionId } = chatInputStore.getState()
    if (draftSessionId !== sessionId) return
    const end = token.start + 1 + token.query.length
    if (
      latest.slice(token.start, end) !== `/${token.query}` ||
      /\S/.test(latest.charAt(end)) ||
      findSlashQuery(latest, end)?.start !== token.start
    )
      return
    const next = insertSlashTemplate(latest, token, end, prompt)
    setInput(next.value)
    incrementUsageCount(template.id)
    requestAnimationFrame(() => {
      const field = textareaRef.current
      if (!field) return
      field.focus()
      field.setSelectionRange(next.caret, next.caret)
      updateSelection()
    })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    /** Ctrl+/ everywhere, and Cmd+/ where the platform's command key is Meta. */
    if (e.key === "/" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      updateSelection()
      setPromptLibraryOpen(true)
    }

    /** Neither a menu key nor Enter may act on text an IME has not committed. */
    const composing = e.nativeEvent.isComposing || e.keyCode === 229

    if (slashOpen && !composing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        const step = e.key === "ArrowDown" ? 1 : -1
        setSlashActive(
          (activeSlashIndex + step + slashMatches.length) % slashMatches.length
        )
        return
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault()
        void applySlashTemplate(slashMatches[activeSlashIndex])
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setSlashDismissedAt(slash?.start ?? null)
        return
      }
    }

    if (e.key === "Escape") {
      setPromptLibraryOpen(false)
    }

    /** An Enter that commits an IME candidate must not send the message. */
    if (composing) return

    if (e.key === "Enter" && !e.shiftKey && !isLoading) {
      e.preventDefault()
      /** `/sum` typed before the first template read lands is a template pick, not a message. */
      if (slash && slash.start !== slashDismissedAt && templatesLoading) return
      void handleSend()
    }
  }

  const handleSend = async () => {
    /**
     * Don't start a new turn while one is in flight (the action button is a
     * Stop button then; this guards programmatic/edge callers too). `isLoading`
     * only flips after onSend, so a synchronous ref guards the async gap below
     * (capturing a screenshot) against a second Enter triggering a double send.
     */
    if (isLoading || sendingRef.current) return
    if (refuseWhileAnsweringElsewhere()) return
    sendingRef.current = true

    await runThen(
      async () => {
        const selectedTabNums = selectedTabIds.map((id) => parseInt(id, 10))
        const pendingTabCount = selectedTabNums.filter(
          (tabId) => loadingIds?.[tabId]
        ).length
        const pendingPageCount = readingPage ? 1 : 0
        const readingCount =
          pendingPageCount + (tabAccess ? pendingTabCount : 0)
        if (readingCount > 0) {
          toast({
            title: t("chat.input.reading_tabs_title"),
            description: t("chat.input.reading_tabs_body", {
              count: readingCount
            })
          })
          return
        }

        /** A file still being read would be dropped from the turn, so the send waits for it. */
        if (pendingFileCount > 0) {
          toast({
            title: t("chat.input.processing_files_title"),
            description: t("chat.input.processing_files_body", {
              count: pendingFileCount
            })
          })
          return
        }

        /** A failed file would silently go missing from the turn, so the send waits for it to be removed or retried. */
        if (failedFileCount > 0) {
          toast({
            title: t("chat.input.failed_files_title"),
            description: t("chat.input.failed_files_body", {
              count: failedFileCount
            })
          })
          return
        }

        /**
         * Auto-attach a fresh screenshot when enabled for a vision model — but
         * never override an image the user staged manually.
         */
        let outgoingImages = images
        if (
          autoScreenshotOnVision &&
          !visionUnsupported &&
          images.length === 0
        ) {
          const shot = await captureScreenshotAttachment()
          if (shot) outgoingImages = [shot]
        }

        /**
         * Only what this send took is cleared, and only once the message is
         * stored: a refused send (no model, busy) keeps every attachment, and
         * a file or image added meanwhile stays staged for the next message.
         */
        const submittedFiles = readyStates.map((state) => state.file)
        const submittedImageIds = images.map((image) => image.imageId)
        onSend(
          undefined,
          undefined,
          successfulFiles.length > 0 ? successfulFiles : undefined,
          outgoingImages.length > 0 ? outgoingImages : undefined,
          () => {
            for (const file of submittedFiles) releaseProcessingState(file)
            for (const imageId of submittedImageIds) removeImage(imageId)
          }
        )
      },
      () => {
        sendingRef.current = false
      }
    )
  }

  const handleSelectPrompt = async (prompt: string) => {
    const { start, end } = selectionRange

    const addSpaceIfNeeded = (before: string, after: string) => {
      let result = prompt
      if (before && !/\s$/.test(before)) result = ` ${result}`
      if (after && !/^\s/.test(after)) result = `${result} `
      return result
    }

    if (start !== null && end !== null) {
      if (start !== end) {
        const before = input.slice(0, start)
        const after = input.slice(end)
        const newPrompt = addSpaceIfNeeded(before, after)
        setInput(before + newPrompt + after)
      } else {
        const before = input.slice(0, start)
        const after = input.slice(start)
        const newPrompt = addSpaceIfNeeded(before, after)
        setInput(before + newPrompt + after)
      }
    } else {
      const before = ""
      const after = input
      const newPrompt = addSpaceIfNeeded(before, after)
      setInput(newPrompt + input)
    }
    setPromptLibraryOpen(false)
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const pos = (start ?? 0) + prompt.length
        textareaRef.current.focus()
        textareaRef.current.setSelectionRange(pos, pos)
      }
    })
  }

  const handleFilesSelected = useCallback(
    (files: FileList) => {
      const { acceptedFiles, rejectedImages } = splitDropFiles(
        Array.from(files)
      )
      handleImageFiles(rejectedImages)
      if (acceptedFiles.length > 0) {
        processFiles(fileListFromFiles(acceptedFiles))
      }
    },
    [processFiles, handleImageFiles]
  )

  const retryFile = useCallback(
    (file: File) => {
      void processFiles([file])
    },
    [processFiles]
  )

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const pastedImages = Array.from(e.clipboardData.files).filter((f) =>
        f.type.startsWith("image/")
      )
      if (pastedImages.length > 0) {
        e.preventDefault()
        handleImageFiles(pastedImages)
      }
    },
    [handleImageFiles]
  )

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(false)

      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const files = Array.from(e.dataTransfer.files)
        const { acceptedFiles, rejectedImages } = splitDropFiles(files)

        handleImageFiles(rejectedImages)

        if (acceptedFiles.length > 0) {
          processFiles(fileListFromFiles(acceptedFiles))
        }
      }
    },
    [processFiles, handleImageFiles]
  )

  const resetSelectionAttachments = useCallback(() => {
    clearImages()
    clearAllProcessingStates()
  }, [clearImages, clearAllProcessingStates])
  const reportSelectionError = useCallback(() => {
    toast({ description: t("selection_button.panel.open_chat_failed") })
  }, [toast, t])
  useSelectionHandoff({
    textareaRef,
    onNewChat: resetSelectionAttachments,
    onError: reportSelectionError
  })

  const selectedTabNums = selectedTabIds.map((id) => parseInt(id, 10))
  const pendingTabCount = selectedTabNums.filter(
    (tabId) => loadingIds?.[tabId]
  ).length
  const isPreparingTabContext =
    readingPage || (tabAccess && pendingTabCount > 0)
  const isProcessingFiles = pendingFileCount > 0
  const hasFailedFiles = failedFileCount > 0
  return (
    <div className="relative">
      {filePickerRef && (
        <FilePickerInput
          ref={filePickerRef}
          acceptImages={!visionUnsupported}
          onFilesSelected={(files) => {
            handleFilesSelected(files)
            textareaRef.current?.focus()
          }}
        />
      )}
      {promptLibraryOpen && (
        <Suspense fallback={null}>
          <PromptSelectorSheet
            open={promptLibraryOpen}
            onSelect={handleSelectPrompt}
            onClose={() => setPromptLibraryOpen(false)}
            variableContext={variableContext}
          />
        </Suspense>
      )}

      {slashOpen && (
        <SlashPromptMenu
          templates={slashMatches}
          activeIndex={activeSlashIndex}
          onSelect={(template) => void applySlashTemplate(template)}
          onActiveChange={setSlashActive}
        />
      )}

      <StorageFullNotice />
      {searchHint && !searchHint.answered && (
        <Suspense fallback={null}>
          <WebSearchProviderNotice />
        </Suspense>
      )}
      {languageHint?.language && (
        <Suspense fallback={null}>
          <SearchLanguageNotice />
        </Suspense>
      )}

      <ComposerShell
        isFocused={focused}
        isDragging={isDragging}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}>
        <ChatInputDragOverlay isDragging={isDragging} />
        <SelectionContextChips />
        {tabAccess && <SelectedTabChips stagedPageId={stagedSummaryPage?.id} />}
        <StagedAttachmentChips
          states={processingStates}
          images={images}
          page={stagedSummaryPage}
          readingPage={readingPage}
          onReadPage={(how) => void rereadSummaryPage(how)}
          onRemovePage={() =>
            chatInputStore.setState({
              stagedSummaryPage: undefined,
              pageReadRequest: undefined
            })
          }
          onRemoveFile={clearProcessingState}
          onRetryFile={retryFile}
          onRemoveImage={removeImage}
        />
        <PageCutNotice pages={pageTexts} draft={input} />
        <Textarea
          id="chat-input-textarea"
          ref={textareaRef}
          /** Otherwise the browser saves an open tab's draft to disk itself. */
          autoComplete="off"
          placeholder={t("chat.input.placeholder")}
          aria-label={t("chat.input.message_label")}
          aria-describedby="chat-input-hint"
          aria-keyshortcuts="Control+/ Meta+/"
          {...(slashOpen
            ? {
                role: "combobox",
                "aria-expanded": true,
                "aria-controls": SLASH_MENU_ID,
                "aria-activedescendant": slashOptionId(
                  slashMatches[activeSlashIndex].id
                )
              }
            : {})}
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            updateSelection()
            /** A dismissed menu stays dismissed only while the same slash is being typed. */
            if (!findSlashQuery(e.target.value, e.target.selectionStart)) {
              setSlashDismissedAt(null)
            }
          }}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          onSelect={updateSelection}
          onKeyUp={updateSelection}
          onFocus={() => {
            setFocused(true)
            updateSelection()
          }}
          onBlur={() => setFocused(false)}
          className={cn(
            "max-h-75 min-h-11 w-full resize-none border-0 bg-transparent",
            "pb-14 pl-4 pr-14 pt-3 text-sm leading-relaxed scrollbar-none",
            "focus-visible:ring-0 focus-visible:ring-offset-0",
            "placeholder:text-foreground-tertiary"
          )}
        />

        <span id="chat-input-hint" className="sr-only">
          {t("chat.input.placeholder")}
        </span>

        <ChatInputToolbar
          capacity={
            <Suspense fallback={null}>
              <ContextCapacity
                autoScreenshot={
                  !!autoScreenshotOnVision &&
                  !visionUnsupported &&
                  !images.length
                }
                files={processingStates}
                images={images}
                removeFile={clearProcessingState}
                removeImage={removeImage}
                tabs={tabContents}
                tabsOn={Boolean(tabAccess)}
              />
            </Suspense>
          }
          contextTriggerRef={contextTriggerRef}
          isLoading={isLoading}
          onFilesSelected={handleFilesSelected}
          processingStates={processingStates}
          onRemoveFile={clearProcessingState}
          acceptImages={!visionUnsupported}
          images={images}
          onRemoveImage={removeImage}
          onCaptureScreenshot={captureScreenshot}
          showScreenshot={!visionUnsupported}
        />

        <div className="absolute right-3 top-3">
          <SendOrStopButton
            onSend={handleSend}
            stopGeneration={stopGeneration}
            disabledSend={
              isPreparingTabContext || isProcessingFiles || hasFailedFiles
            }
            sendBusy={isPreparingTabContext || isProcessingFiles}
            hasContent={
              input.trim().length > 0 ||
              selectionContext.length > 0 ||
              images.length > 0 ||
              successfulFiles.length > 0
            }
            sendLabel={
              isPreparingTabContext
                ? t("chat.input.reading_tabs_button")
                : isProcessingFiles
                  ? t("chat.input.processing_files_button")
                  : hasFailedFiles
                    ? t("chat.input.failed_files_button")
                    : undefined
            }
          />
        </div>
      </ComposerShell>
    </div>
  )
})
