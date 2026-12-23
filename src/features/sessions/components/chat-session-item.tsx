import { MessageSquare, Pencil, Pin, PinOff, Tag, Trash2 } from "lucide-react"
import { useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  ActionsMenu,
  type MenuActionGroup,
  TooltipActionButton
} from "@/components/actions"
import { useChatExport } from "@/features/sessions/hooks/use-export-chat"
import { exportActionGroup } from "@/features/sessions/lib/export-action-group"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"
import { cn } from "@/lib/class-names"
import type { ChatSession } from "@/types"
import { InlineTitleEditor } from "./inline-title-editor"
import { SessionTagsDialog } from "./session-tags-dialog"

export interface ChatSessionItemProps {
  session: ChatSession
  isActive: boolean
  isKeyboardActive: boolean
  onClick: (id: string) => void
  onDelete: (id: string) => void
}

export const ChatSessionItem = ({
  session,
  isActive,
  isKeyboardActive,
  onClick,
  onDelete
}: ChatSessionItemProps) => {
  const { t } = useTranslation()
  const { sessions, togglePinSession, setSessionTags, setSessionTitle } =
    useChatSessions(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const refocus = useRef(false)
  const titleId = useId()
  const detailId = useId()
  const { exportSessionAsPdf, exportSessionAsJson, exportSessionAsMarkdown } =
    useChatExport()

  const current = sessions.find((s) => s.id === session.id)
  const isPinned = current?.pinned ?? session.pinned ?? false
  const [renderedAt] = useState(() => new Date())
  const updatedDate = new Date(session.updatedAt)
  const isToday = updatedDate.toDateString() === renderedAt.toDateString()
  /** Today shows the time; any other day shows the date, so the line is never a bare clock. */
  const updatedLabel = isToday
    ? updatedDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : updatedDate.toLocaleDateString([], { month: "short", day: "numeric" })
  const tagsLabel = session.tags?.length
    ? session.tags.map((tag) => `#${tag}`).join(" ")
    : ""
  const detail = [tagsLabel, session.modelId, updatedLabel]
    .filter(Boolean)
    .join(" · ")

  const menuGroups: MenuActionGroup[] = current
    ? [
        {
          key: "edit",
          actions: [
            {
              key: "rename",
              label: t("sessions.rename.action"),
              icon: <Pencil className="icon-sm" />,
              onClick: () => setRenaming(true)
            },
            {
              key: "tags",
              label: t("sessions.tags.action"),
              icon: <Tag className="icon-sm" />,
              onClick: () => setTagsOpen(true)
            }
          ]
        },
        exportActionGroup(t, {
          onPdf: () => exportSessionAsPdf(current),
          onMarkdown: () => exportSessionAsMarkdown(current),
          onJson: () => exportSessionAsJson(current)
        }),
        {
          key: "delete",
          actions: [
            {
              key: "delete",
              label: t("sessions.delete.tooltip"),
              ariaLabel: t("sessions.delete.aria_label", {
                title: session.title
              }),
              icon: <Trash2 className="icon-sm" />,
              destructive: true,
              onClick: () => onDelete(session.id)
            }
          ]
        }
      ]
    : []

  return (
    <div
      className={cn(
        "group relative mb-0.5 flex w-full items-center overflow-hidden rounded-control transition-all duration-200",
        isActive
          ? "bg-app-primary-soft text-sidebar-accent-foreground ring-1 ring-sidebar-ring/25"
          : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
        isKeyboardActive && "ring-2 ring-primary ring-inset"
      )}>
      {isActive && (
        <div className="absolute bottom-1 left-0 top-1 w-0.5 rounded-chip bg-sidebar-primary" />
      )}
      {renaming ? (
        <div className="flex min-w-0 flex-1 items-center gap-2 p-1.5">
          <MessageSquare className="icon-xs shrink-0 text-muted-foreground" />
          <InlineTitleEditor
            value={session.title}
            ariaLabel={t("sessions.rename.input_label")}
            onSave={(title) => setSessionTitle(session.id, title)}
            onClose={(focus) => {
              refocus.current = focus
              setRenaming(false)
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 rounded-control p-1.5 text-left select-none outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
          aria-labelledby={`${titleId} ${detailId}`}
          onClick={() => onClick(session.id)}
          ref={(button) => {
            if (!button || !refocus.current) return
            refocus.current = false
            button.focus()
          }}>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div
              className={cn(
                "shrink-0 rounded-control p-1 transition-colors duration-200",
                isActive
                  ? "bg-sidebar-primary/15"
                  : "bg-sidebar-accent/50 group-hover:bg-transparent"
              )}>
              <MessageSquare
                className={cn(
                  "icon-xs",
                  isActive
                    ? "text-sidebar-primary"
                    : "text-muted-foreground group-hover:text-sidebar-foreground"
                )}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1">
                {isPinned && (
                  <Pin
                    aria-hidden="true"
                    className="icon-xs shrink-0 text-muted-foreground"
                  />
                )}
                <div
                  id={titleId}
                  className="truncate text-xs font-medium leading-tight transition-[mask] group-hover:mask-[linear-gradient(to_right,black_calc(100%-2rem),transparent)]">
                  {session.title}
                </div>
              </div>
              {/* Keeps the title and detail two words apart in the read-out text. */}{" "}
              <div
                id={detailId}
                title={[session.modelId, ...(session.tags ?? [])]
                  .filter(Boolean)
                  .join(" · ")}
                className="mt-0.5 truncate text-micro text-muted-foreground">
                {isPinned && (
                  <span className="sr-only">
                    {t("sessions.actions.pinned")}{" "}
                  </span>
                )}
                {detail}
              </div>
            </div>
          </div>
        </button>
      )}
      <div className="absolute right-0 top-1/2 flex -translate-y-1/2 items-center gap-0.5 pr-1 opacity-0 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        {current && (
          <TooltipActionButton
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 rounded-control transition-all duration-200 hover:bg-state-hover hover:text-foreground focus:bg-state-hover focus:text-foreground focus:opacity-100"
            onClick={() => togglePinSession(session.id)}
            ariaLabel={
              isPinned ? t("sessions.actions.unpin") : t("sessions.actions.pin")
            }
            tooltip={
              isPinned ? t("sessions.actions.unpin") : t("sessions.actions.pin")
            }
            icon={
              isPinned ? (
                <PinOff className="icon-xs" />
              ) : (
                <Pin className="icon-xs" />
              )
            }
          />
        )}
        <ActionsMenu
          groups={menuGroups}
          tooltip={t("sessions.actions.tooltip")}
          ariaLabel={t("sessions.actions.more", { title: session.title })}
          triggerClassName="size-7 shrink-0 rounded-control transition-all duration-200 hover:bg-state-hover hover:text-foreground focus:bg-state-hover focus:text-foreground focus:opacity-100"
        />
      </div>
      <SessionTagsDialog
        open={tagsOpen}
        onOpenChange={setTagsOpen}
        tags={current?.tags ?? []}
        onSave={(tags) =>
          setSessionTags?.(session.id, tags) ?? Promise.resolve()
        }
      />
    </div>
  )
}
