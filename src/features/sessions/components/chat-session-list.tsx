import { useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso"
import {
  SCROLL_REGION_FOCUS_CLASS,
  scrollRegionProps
} from "@/components/layout/scroll-region"
import { ChatSessionEmpty } from "@/features/sessions/components/chat-session-empty"
import { ChatSessionGroupLabel } from "@/features/sessions/components/chat-session-group-label"
import { ChatSessionItem } from "@/features/sessions/components/chat-session-item"
import type { SessionListRow } from "@/features/sessions/lib/group-chat-sessions"

export interface ChatSessionListProps {
  rows: SessionListRow[]
  hasSessions: boolean
  currentSessionId: string | null
  activeResultId?: string
  onSelect: (id: string) => void
  onDelete: (id: string) => void
  onCreate?: () => void
  /** Keyword matches in messages are shown beside the list, so "nothing" is wrong. */
  suppressEmptySearch?: boolean
}

export const ChatSessionList = ({
  rows,
  hasSessions,
  currentSessionId,
  activeResultId,
  onSelect,
  onDelete,
  onCreate,
  suppressEmptySearch = false
}: ChatSessionListProps) => {
  const { t } = useTranslation()
  const listRef = useRef<VirtuosoHandle>(null)

  useEffect(() => {
    if (activeResultId === undefined) return
    const index = rows.findIndex(
      (row) => row.type === "session" && row.session.id === activeResultId
    )
    if (index !== -1) listRef.current?.scrollIntoView({ index })
  }, [activeResultId, rows])

  if (!hasSessions) return <ChatSessionEmpty onCreate={onCreate} />
  if (rows.length === 0) {
    return suppressEmptySearch ? null : <ChatSessionEmpty variant="search" />
  }

  return (
    <Virtuoso
      ref={listRef}
      data={rows}
      computeItemKey={(_index, row) =>
        row.type === "group" ? `group-${row.id}` : `session-${row.session.id}`
      }
      {...scrollRegionProps(t("sessions.selector.title"))}
      className={`scrollbar-none ${SCROLL_REGION_FOCUS_CLASS}`}
      itemContent={(_index, row) =>
        row.type === "group" ? (
          <ChatSessionGroupLabel id={row.id} />
        ) : (
          <ChatSessionItem
            session={row.session}
            isActive={row.session.id === currentSessionId}
            isKeyboardActive={row.session.id === activeResultId}
            onClick={onSelect}
            onDelete={onDelete}
          />
        )
      }
    />
  )
}
