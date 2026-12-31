import { Captions, Layers, Plus } from "lucide-react"
import { lazy, Suspense, type Ref, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger
} from "@/components/ui/sheet"
import { useContextSettings } from "@/features/chat/hooks/use-context-settings"
import { useContextTabOptions } from "@/features/chat/hooks/use-context-tab-options"
import type { VideoSource } from "@/features/chat/lib/video-reader"
import {
  chatInputStore,
  useChatInputStore
} from "@/features/chat/stores/chat-input-store"
import { useSelectionContext } from "@/features/chat/stores/selection-context-store"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { rereadTab } from "@/features/tabs/hooks/use-tab-contents"
import { useSelectedTabsStore } from "@/features/tabs/stores/selected-tabs-store"
import { LazyWebSearchSetup } from "@/features/web-search/components/web-search-setup"
import { cn } from "@/lib/class-names"
import type { FileProcessingState } from "@/lib/file-processors/types"
import { classifyEndpointScope } from "@/lib/providers/endpoint-scope"
import type { ImageAttachment } from "@/types"
import { CopyButton } from "../copy-button"
import { PageReadNote } from "../page-read"
import { PreviewTextBlock } from "../preview-sheet"
import { AttachmentList } from "./attachment-list"
import { ContextMainView } from "./context-main-view"
import { ContextSubView } from "./context-sub-view"
import { buildContextSummary, countContextSources } from "./context-summary"
import { TabContextPanel } from "./tab-context-panel"

const VideoNotes = lazy(() => import("./video-notes"))

const PermissionsPanel = lazy(async () => ({
  default: (await import("@/features/permissions/components/permissions-panel"))
    .PermissionsPanel
}))

const EMPTY_PROCESSING_STATES: FileProcessingState[] = []
const EMPTY_IMAGES: ImageAttachment[] = []

export const ContextSettingsMenu = ({
  triggerRef,
  attachmentCount = 0,
  onFilesSelected,
  disabled = false,
  acceptImages = false,
  processingStates = EMPTY_PROCESSING_STATES,
  onRemoveFile,
  images = EMPTY_IMAGES,
  onRemoveImage,
  onCaptureScreenshot,
  showScreenshot = false
}: {
  triggerRef?: Ref<HTMLButtonElement>
  attachmentCount?: number
  onFilesSelected?: (files: FileList) => void
  disabled?: boolean
  acceptImages?: boolean
  processingStates?: FileProcessingState[]
  onRemoveFile?: (file: File) => void
  images?: ImageAttachment[]
  onRemoveImage?: (imageId: string) => void
  onCaptureScreenshot?: () => void
  showScreenshot?: boolean
}) => {
  const { t } = useTranslation()
  const stagedPageId = useChatInputStore((state) => state.stagedSummaryPage?.id)
  const { items: selections } = useSelectionContext()
  const [open, setOpen] = useState(false)
  const [settingUpSearch, setSettingUpSearch] = useState(false)
  const settings = useContextSettings(() => {
    setOpen(false)
    setSettingUpSearch(true)
  })
  const { selectedProviderBaseUrl } = useProviderModels()
  const remoteProvider =
    Boolean(selectedProviderBaseUrl.trim()) &&
    classifyEndpointScope(selectedProviderBaseUrl) === "remote"
  const tabs = useContextTabOptions({
    tabAccess: settings.tabAccess,
    excludedPatterns: settings.excludedPatterns,
    perSiteProfileList: settings.perSiteProfileList
  })

  const [video, setVideo] = useState<VideoSource>()
  /**
   * In-sheet sub-views: a tab preview (previewTabId set) or the attachment list
   * ("attachments") replace the main panel instead of opening a second sheet, so
   * the user never loses their place in the Context sheet.
   */
  const [view, setView] = useState<"main" | "attachments" | "permissions">(
    "main"
  )

  const visibleView =
    view === "attachments" && attachmentCount === 0 ? "main" : view

  const handleRemoveFile = (file: File) => {
    if (attachmentCount <= 1) setView("main")
    onRemoveFile?.(file)
  }
  const handleRemoveImage = (imageId: string) => {
    if (attachmentCount <= 1) setView("main")
    onRemoveImage?.(imageId)
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    /** The list is read at mount; tabs opened since then appear on open. */
    if (next) void tabs.refreshTabs()
    if (!next) {
      setVideo(undefined)
      setView("main")
      tabs.closePreview()
    }
  }

  const previewContent = tabs.previewTab?.html?.trim()
  const { previewTabId, previewTab } = tabs
  const contextInput = {
    /** A staged page that is also a selected tab is sent once. */
    pageStaged:
      stagedPageId !== undefined &&
      !(settings.tabAccess && tabs.selectedTabIds.includes(stagedPageId)),
    selectionCount: selections.length,
    tabAccess: settings.tabAccess,
    selectedTabCount: tabs.selectedTabIds.length,
    fileCount: Math.max(0, attachmentCount - images.length),
    imageCount: images.length
  }
  const contextSummary = buildContextSummary(contextInput, t)
  const contextCount = countContextSources(contextInput)

  return (
    <>
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <TooltipActionButton
          trigger={
            <SheetTrigger
              ref={triggerRef}
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 rounded-control text-muted-foreground hover:bg-state-hover hover:text-foreground"
                  aria-label={
                    contextCount > 0
                      ? t("chat.context.button_label", { count: contextCount })
                      : t("chat.context.button_tooltip")
                  }
                />
              }
            />
          }
          label={t("tabs.context")}
          tooltip={t("chat.context.button_tooltip")}
          icon={
            /*
             * How many sources the next message carries, readable without
             * opening the sheet. Nothing attached shows no badge.
             */
            <span className="relative inline-flex">
              <Plus className="icon-sm" aria-hidden="true" />
              {contextCount > 0 && (
                <span
                  aria-hidden="true"
                  className="-right-1.5 -top-1 absolute min-w-3 rounded-full bg-app-primary-soft px-0.5 text-center text-nano leading-3 tabular-nums text-app-primary">
                  {contextCount}
                </span>
              )}
            </span>
          }
        />
        <SheetContent
          side="right"
          className={cn(
            "gap-2 overflow-hidden p-2 data-[side=right]:w-[min(28rem,calc(100vw-1.5rem))] data-[side=right]:sm:max-w-md",
            video && "data-[side=right]:w-[calc(100vw-1rem)]"
          )}
          /**
           * Every text and leading glyph in this sheet sits on one content edge
           * 18px from the sheet's outer edge (8px sheet inset + 10px inner), and
           * every trailing glyph is optically 18px from the right edge. A
           * trailing hit-area therefore carries a smaller box inset than its
           * leading side: 18px minus the button's own padding.
           */
          closeButtonClassName="top-2 right-3">
          <SheetHeader className="p-0 pl-2.5 pr-10">
            <SheetTitle className="flex items-center gap-2">
              {video ? (
                <Captions className="icon-sm" />
              ) : (
                <Layers className="icon-sm" />
              )}
              {video ? t("media.title") : t("tabs.context")}
            </SheetTitle>
            {/* The summary used to be a bordered card at the top of the main
                view, spending a full boxed row plus its own uppercase label on
                one line of text, and vanishing in the sub-views even though the
                context it names does not change. As the sheet's description it
                sits under the title where a subtitle belongs, needs no label to
                be understood, and stays visible everywhere. */}
            <SheetDescription className={video ? "sr-only" : undefined}>
              {video ? video.title : contextSummary}
            </SheetDescription>
          </SheetHeader>
          {video && settings.tabAccess ? (
            <ContextSubView
              title={video.title}
              onBack={() => setVideo(undefined)}>
              <Suspense fallback={<output>{t("common.loading")}</output>}>
                <VideoNotes source={video} />
              </Suspense>
            </ContextSubView>
          ) : tabs.previewTabId ? (
            <ContextSubView
              title={tabs.previewTab?.title || t("tabs.inspector.untitled")}
              onBack={tabs.closePreview}
              headerActions={
                <>
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {t("tabs.inspector.chars", {
                      count: previewContent?.length ?? 0
                    })}
                  </span>
                  {previewContent && <CopyButton text={previewContent} />}
                </>
              }>
              {previewTabId && previewTab?.read && (
                <div className="pb-1.5">
                  <PageReadNote
                    read={previewTab.read}
                    busy={tabs.getTabStatus(previewTabId).loading}
                    onChange={(how) => void rereadTab(previewTabId, how)}
                  />
                </div>
              )}
              <ScrollArea className="min-h-0 flex-1 rounded-control border border-border bg-surface-sunken">
                <PreviewTextBlock
                  text={previewContent || ""}
                  emptyText={t("tabs.inspector.no_content")}
                />
              </ScrollArea>
            </ContextSubView>
          ) : visibleView === "permissions" ? (
            /*
             * A sub-view, like attachments. It used to close this sheet and
             * open a second one, which left the only way out as a close
             * button: you arrived at permissions and could not get back to
             * the context you opened them from.
             */
            <ContextSubView
              title={t("settings.permissions.title")}
              onBack={() => setView("main")}>
              {/*
              A native scroller, like the sheet's main view. ScrollArea draws a
              track that stays put, which down a long list of toggles reads as
              a second border on the panel; the platform scrollbar shows itself
              while scrolling and gets out of the way afterwards.
            */}
              <div
                data-slot="context-permissions-scroll"
                className="scroll-fade-y min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
                <Suspense fallback={null}>
                  <PermissionsPanel compact />
                </Suspense>
              </div>
            </ContextSubView>
          ) : visibleView === "attachments" ? (
            <ContextSubView
              title={t("chat.input.attachments", { count: attachmentCount })}
              onBack={() => setView("main")}>
              <ScrollArea className="min-h-0 flex-1 overflow-x-hidden">
                <AttachmentList
                  processingStates={processingStates}
                  onRemove={handleRemoveFile}
                  images={images}
                  onRemoveImage={handleRemoveImage}
                />
              </ScrollArea>
            </ContextSubView>
          ) : (
            <ContextMainView
              toggleActions={settings.toggleActions}
              attachmentCount={attachmentCount}
              disabled={disabled}
              acceptImages={acceptImages}
              showScreenshot={showScreenshot}
              onFilesSelected={(files) => {
                setView("main")
                onFilesSelected?.(files)
              }}
              onCaptureScreenshot={() => {
                setView("main")
                onCaptureScreenshot?.()
              }}
              onOpenAttachments={() => setView("attachments")}
              onOpenPermissions={() => setView("permissions")}
              tabList={
                settings.tabAccess ? (
                  <TabContextPanel
                    openVideo={setVideo}
                    onCompare={(readyIds) => {
                      if (readyIds.length < tabs.selectedTabIds.length)
                        useSelectedTabsStore
                          .getState()
                          .setSelectedTabIds(readyIds)
                      const composer = chatInputStore.getState()
                      const prompt = t("smart.comparePrompt")
                      if (!composer.input.startsWith(prompt))
                        composer.setInput(
                          [prompt, composer.input].filter(Boolean).join("\n\n")
                        )
                      handleOpenChange(false)
                      composer.requestFocus()
                    }}
                    filteredTabOptions={tabs.filteredTabOptions}
                    emptyReason={tabs.emptyReason}
                    allVisibleSelected={tabs.allVisibleSelected}
                    toggleAllVisible={tabs.toggleAllVisible}
                    tabContents={tabs.tabContents}
                    getTabStatus={tabs.getTabStatus}
                    selectedTabIds={tabs.selectedTabIds}
                    tabSearch={tabs.tabSearch}
                    setTabSearch={tabs.setTabSearch}
                    refreshTabs={() => void tabs.refreshNow()}
                    toggleTab={tabs.toggleTab}
                    openPreview={tabs.openPreview}
                    remoteProvider={remoteProvider}
                  />
                ) : undefined
              }
            />
          )}
        </SheetContent>
      </Sheet>
      <LazyWebSearchSetup
        open={settingUpSearch}
        onClose={() => setSettingUpSearch(false)}
      />
    </>
  )
}
