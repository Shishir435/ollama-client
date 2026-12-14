import {
  Folder,
  FolderPlus,
  Settings2,
  ArrowRightLeft,
  Bookmark,
  X,
  Files
} from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import { PreviewSheet } from "@/features/chat/components/preview-sheet"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { useLoadStream } from "@/features/chat/stores/load-stream-store"
import { selectionContextStore } from "@/features/chat/stores/selection-context-store"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import { useSelectedTabsStore } from "@/features/tabs/stores/selected-tabs-store"
import { browser } from "@/lib/browser-api"
import { createKnowledgeSet } from "@/lib/knowledge/knowledge-sets"
import {
  isPageLink,
  updateCatalog,
  workspaceById,
  type Workspace,
  type Catalog
} from "@/lib/workspaces/catalog"
import { inWorkspace, useWorkspace, useWorkspaceStore } from "./store"
import { WorkspaceEditor, selectClass } from "./workspace-editor"

const Library = lazy(
  () => import("@/features/knowledge/components/document-library")
)

type View = "create" | "edit" | "move" | "pages" | "files"

export default function WorkspacePicker({
  onChange
}: {
  onChange: () => void
}) {
  const { t } = useTranslation()
  const { catalog, active } = useWorkspaceStore()
  const workspace = useWorkspace()
  const { currentSessionId: sessionId } = useChatSessions(false)
  const { isLoading, isStreaming } = useLoadStream()
  const [view, setView] = useState<View>()
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const busy = isLoading || isStreaming || saving
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setSaving(true)
    setError("")
    try {
      await work()
    } catch {
      setError(t("settings.write_failed"))
    } finally {
      setSaving(false)
    }
  }
  const changeView = (next?: View) => {
    setView(next)
    setError("")
  }
  const activate = async (
    key: string,
    change?: (data: Catalog) => void,
    move = false
  ) => {
    const chat = chatSessionStore.getState()
    if (
      !chat.currentSessionId &&
      active !== key &&
      (chatInputStore.getState().input ||
        chatInputStore.getState().stagedSummaryPage ||
        chatInputStore.getState().hasStagedAttachments)
    )
      await chat.createSession()
    const updated = await updateCatalog((data) => {
      change?.(data)
      data.active = key
    })
    useWorkspaceStore.setState({ catalog: updated, active: key })
    if (active !== key) {
      selectionContextStore.getState().clear()
      useSelectedTabsStore.getState().setSelectedTabIds([])
      const target = chatSessionStore
        .getState()
        .sessions.find((s) => inWorkspace(s))
      chat.setCurrentSessionId(move ? sessionId : (target?.id ?? null))
      onChange()
    }
    changeView()
  }
  const save = (draft: Workspace) =>
    void run(async () => {
      if (
        catalog.items.some(
          (w) =>
            w.id !== draft.id &&
            w.name.toLocaleLowerCase() === draft.name.toLocaleLowerCase()
        )
      ) {
        setError(t("workspaces.duplicate"))
        return
      }
      const knowledgeSetId =
        draft.knowledgeSetId ||
        (await createKnowledgeSet({ name: draft.name })).id
      await activate(draft.id, (data) => {
        const existing =
          view === "edit" ? workspaceById(data, draft.id) : undefined
        if (existing)
          Object.assign(existing, {
            ...draft,
            knowledgeSetId,
            pages: existing.pages
          })
        else data.items.push({ ...draft, knowledgeSetId })
      })
    })
  const pages = (change: (ws: Workspace) => void) =>
    void run(async () => {
      const next = await updateCatalog((data) => {
        const item = workspaceById(data, active)
        if (item) change(item)
      })
      useWorkspaceStore.setState({ catalog: next })
    })
  const options = (
    <>
      <option value="">{t("workspaces.default")}</option>
      {catalog.items.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
    </>
  )
  const alert = error && (
    <p role="alert" className="px-3 py-2 text-xs text-status-danger-text">
      {error}
    </p>
  )
  return (
    <div className="shrink-0 space-y-1 border-b border-sidebar-border p-2">
      <div className="flex items-center gap-1">
        <Folder className="mx-1 size-4 shrink-0 text-muted-foreground" />
        <select
          aria-label={t("workspaces.title")}
          className={selectClass}
          disabled={busy}
          value={active}
          onChange={(e) => {
            const key = e.target.value
            void run(() => activate(key))
          }}>
          {options}
        </select>
        <TooltipActionButton
          variant="ghost"
          size="icon"
          label={t("workspaces.create")}
          disabled={busy}
          onClick={() => changeView("create")}
          icon={FolderPlus}
        />
        {workspace && (
          <TooltipActionButton
            variant="ghost"
            size="icon"
            label={t("workspaces.edit")}
            disabled={busy}
            onClick={() => changeView("edit")}
            icon={Settings2}
          />
        )}
      </div>
      {catalog.items.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {workspace && (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => changeView("pages")}>
                <Bookmark />
                {t("workspaces.pages")}
              </Button>
              {!workspace.localOnly && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => changeView("files")}>
                  <Files />
                  {t("smart.library")}
                </Button>
              )}
            </>
          )}
          {sessionId && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => changeView("move")}>
              <ArrowRightLeft />
              {t("workspaces.move")}
            </Button>
          )}
        </div>
      )}
      {!view && alert}
      {view && (
        <PreviewSheet
          className="data-[side=right]:w-[calc(100vw-1rem)]"
          open
          onOpenChange={(open) => {
            if (!open && !saving) changeView()
          }}
          title={t("workspaces." + view)}>
          {alert}
          {(view === "create" || view === "edit") && (
            <WorkspaceEditor
              initial={view === "edit" ? workspace : undefined}
              save={save}
              busy={busy}
              remove={() => setConfirm(true)}
            />
          )}
          {view === "move" && sessionId && (
            <div className="space-y-2 p-4">
              {[{ id: "", name: t("workspaces.default") }, ...catalog.items]
                .filter((w) => w.id !== active)
                .map((w) => (
                  <Button
                    className="w-full justify-start"
                    variant="outline"
                    key={w.id}
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        activate(
                          w.id,
                          (data) => {
                            if (w.id) data.membership[sessionId] = w.id
                            else delete data.membership[sessionId]
                          },
                          true
                        )
                      )
                    }>
                    {w.name}
                  </Button>
                ))}
            </div>
          )}
          {view === "files" && workspace && !workspace.localOnly && (
            <div className="p-4">
              <Suspense fallback={null}>
                <Library knowledgeSetId={workspace.knowledgeSetId} />
              </Suspense>
            </div>
          )}
          {view === "pages" && workspace && (
            <div className="space-y-3 p-4">
              <Button
                disabled={busy}
                onClick={async () => {
                  const [tab] = await browser.tabs
                    .query({ active: true, currentWindow: true })
                    .catch(() => [])
                  if (!tab?.url || tab.incognito || !isPageLink(tab.url)) {
                    setError(t("smart.readError"))
                    return
                  }
                  const url = tab.url
                  pages((item) => {
                    item.pages = [
                      { title: tab.title || url, url },
                      ...item.pages.filter((p) => p.url !== url)
                    ]
                  })
                }}>
                {t("workspaces.bookmark")}
              </Button>
              <ul className="divide-y">
                {workspace.pages.map((page) => (
                  <li className="flex items-center gap-1 py-2" key={page.url}>
                    <a
                      className="min-w-0 flex-1 text-sm hover:underline"
                      href={page.url}
                      target="_blank"
                      rel="noopener noreferrer">
                      <span className="block truncate">{page.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {new URL(page.url).hostname}
                      </span>
                    </a>
                    <TooltipActionButton
                      disabled={busy}
                      variant="ghost"
                      size="icon"
                      label={t("common.remove") + " " + page.title}
                      onClick={() =>
                        pages((item) => {
                          item.pages = item.pages.filter(
                            (p) => p.url !== page.url
                          )
                        })
                      }
                      icon={X}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ConfirmActionDialog
            open={confirm}
            onOpenChange={setConfirm}
            destructive
            title={t("workspaces.delete")}
            description={t("workspaces.keep")}
            confirmLabel={t("common.remove")}
            onConfirm={() => {
              setConfirm(false)
              void run(() =>
                activate("", (data) => {
                  data.items = data.items.filter((w) => w.id !== active)
                  for (const [chatId, id] of Object.entries(data.membership))
                    if (id === active) delete data.membership[chatId]
                })
              )
            }}
          />
        </PreviewSheet>
      )}
    </div>
  )
}
