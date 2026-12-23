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
import { confirmLeavingTemporaryChat } from "@/features/sessions/stores/temporary-chat"
import { useSelectedTabsStore } from "@/features/tabs/stores/selected-tabs-store"
import { browser } from "@/lib/browser-api"
import {
  createKnowledgeSet,
  deleteKnowledgeSet
} from "@/lib/knowledge/knowledge-sets"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import {
  isPageLink,
  isWorkspaceUnavailable,
  updateCatalog,
  workspaceById,
  type Workspace,
  type Catalog
} from "@/lib/workspaces/catalog"
import {
  inWorkspace,
  reloadWorkspaces,
  useWorkspace,
  useWorkspaceStore
} from "./store"
import { WorkspaceEditor, selectClass } from "./workspace-editor"

const Library = lazy(
  () => import("@/features/knowledge/components/document-library")
)

class DuplicateName extends Error {}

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
  const [moveTo, setMoveTo] = useState<{ id: string; name: string }>()
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const busy = isLoading || isStreaming || saving
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setSaving(true)
    setError("")
    try {
      await work()
    } catch (error) {
      if (isWorkspaceUnavailable(error)) {
        setError(t("workspaces.gone"))
        await reloadWorkspaces().catch(() => undefined)
      } else setError(t("settings.write_failed"))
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
    if (active !== key && !(await confirmLeavingTemporaryChat(chat))) return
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
  const isDuplicate = (data: Catalog, draft: Workspace) =>
    data.items.some(
      (w) =>
        w.id !== draft.id &&
        w.name.toLocaleLowerCase() === draft.name.toLocaleLowerCase()
    )
  const save = (draft: Workspace) =>
    void run(async () => {
      if (isDuplicate(catalog, draft)) {
        setError(t("workspaces.duplicate"))
        return
      }
      let created = ""
      try {
        const knowledgeSetId =
          draft.knowledgeSetId ||
          (created = (await createKnowledgeSet({ name: draft.name })).id)
        await activate(draft.id, (data) => {
          if (isDuplicate(data, draft)) throw new DuplicateName()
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
      } catch (error) {
        if (created) await deleteKnowledgeSet(created).catch(() => undefined)
        if (!(error instanceof DuplicateName)) throw error
        setError(t("workspaces.duplicate"))
      }
    })
  const moveChat = (key: string) =>
    run(() =>
      activate(
        key,
        (data) => {
          if (!sessionId) return
          if (key) data.membership[sessionId] = key
          else delete data.membership[sessionId]
        },
        true
      )
    )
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
          {sessionId && !isTemporaryChatId(sessionId) && (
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
              {[
                { id: "", name: t("workspaces.default"), localOnly: false },
                ...catalog.items
              ]
                .filter((w) => w.id !== active)
                .map((w) => (
                  <Button
                    className="w-full justify-start"
                    variant="outline"
                    key={w.id}
                    disabled={busy}
                    onClick={() => {
                      if (workspace?.localOnly && !w.localOnly) setMoveTo(w)
                      else void moveChat(w.id)
                    }}>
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
                      label={t("workspaces.removePage", { title: page.title })}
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
            open={!!moveTo}
            onOpenChange={(open) => {
              if (!open) setMoveTo(undefined)
            }}
            destructive
            title={t("workspaces.move")}
            description={t("workspaces.unrestricted")}
            confirmLabel={t("workspaces.move")}
            onConfirm={() => {
              const key = moveTo?.id ?? ""
              setMoveTo(undefined)
              void moveChat(key)
            }}
          />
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
