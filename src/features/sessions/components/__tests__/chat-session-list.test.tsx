import { fireEvent, render, screen } from "@testing-library/react"
import type React from "react"
import { describe, expect, it, vi } from "vitest"
import type { MenuActionGroup } from "@/components/actions"
import { ChatSessionList } from "@/features/sessions/components/chat-session-list"
import { buildSessionListRows } from "@/features/sessions/lib/group-chat-sessions"
import type { ChatSession } from "@/types"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, unknown>) =>
      typeof fallback === "string" ? fallback : key
  })
}))

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
    ...rest
  }: {
    data: unknown[]
    itemContent: (index: number, item: unknown) => React.ReactNode
  } & React.HTMLAttributes<HTMLDivElement>) => (
    <div {...rest}>{data.map((item, index) => itemContent(index, item))}</div>
  )
}))

vi.mock("@/components/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/actions")>()),
  ActionsMenu: ({ groups }: { groups: MenuActionGroup[] }) => (
    <div>
      {groups
        .flatMap(({ actions }) => actions)
        .filter(({ destructive }) => destructive)
        .map(({ key, onClick }) => (
          <button key={key} type="button" onClick={onClick}>
            delete
          </button>
        ))}
    </div>
  )
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => {
  const mockNow = new Date("2026-06-06T12:00:00").getTime()
  const mockDay = 24 * 60 * 60 * 1000
  return {
    useChatSessions: () => ({
      sessions: [
        { id: "today", title: "today", updatedAt: mockNow },
        { id: "older", title: "older", updatedAt: mockNow - 8 * mockDay }
      ]
    })
  }
})

vi.mock("@/features/sessions/hooks/use-export-chat", () => ({
  useChatExport: () => ({
    exportSessionAsPdf: vi.fn(),
    exportSessionAsJson: vi.fn()
  })
}))

const now = new Date("2026-06-06T12:00:00").getTime()
const day = 24 * 60 * 60 * 1000

const session = (id: string, updatedAt: number): ChatSession => ({
  id,
  title: id,
  createdAt: updatedAt,
  updatedAt,
  messages: []
})

const FilteredList = ({
  sessions,
  query = "",
  ...props
}: Omit<
  React.ComponentProps<typeof ChatSessionList>,
  "rows" | "hasSessions"
> & {
  sessions: ChatSession[]
  query?: string
}) => (
  <ChatSessionList
    {...props}
    rows={buildSessionListRows(sessions, query)}
    hasSessions={sessions.length > 0}
  />
)

describe("ChatSessionList", () => {
  it("renders grouped sessions and delegates active row actions", () => {
    vi.useFakeTimers({ now })
    const onSelect = vi.fn()
    const onDelete = vi.fn()

    render(
      <FilteredList
        sessions={[session("today", now), session("older", now - 8 * day)]}
        currentSessionId="today"
        onSelect={onSelect}
        onDelete={onDelete}
      />
    )

    const list = screen.getByRole("region", { name: "sessions.selector.title" })
    expect(list).toHaveAttribute("tabindex", "0")
    expect(list.className).toContain("focus-visible:outline-2")
    expect(screen.getByText("sessions.groups.today")).toBeInTheDocument()
    expect(screen.getByText("sessions.groups.older")).toBeInTheDocument()

    const todayButton = screen.getByRole("button", { name: /^today/ })
    expect(todayButton.parentElement).toHaveClass("bg-app-primary-soft")
    fireEvent.click(todayButton)
    expect(onSelect).toHaveBeenCalledWith("today")

    fireEvent.click(screen.getAllByText("delete")[0])
    expect(onDelete).toHaveBeenCalledWith("today")
    vi.useRealTimers()
  })

  it("filters sessions by title and shows a no-match state", () => {
    vi.useFakeTimers({ now })
    const props = {
      sessions: [
        session("Release notes", now),
        session("Provider setup", now - day)
      ],
      currentSessionId: null,
      onSelect: vi.fn(),
      onDelete: vi.fn()
    }
    const { rerender } = render(<FilteredList {...props} query="provider" />)

    expect(screen.getByText("Provider setup")).toBeInTheDocument()
    expect(screen.queryByText("Release notes")).not.toBeInTheDocument()

    rerender(<FilteredList {...props} query="missing" />)
    expect(screen.getByText("sessions.selector.no_matches")).toBeInTheDocument()
    vi.useRealTimers()
  })

  it("matches the filter against session tags too", () => {
    vi.useFakeTimers({ now })
    render(
      <FilteredList
        sessions={[
          { ...session("Alpha", now), tags: ["Billing"] },
          session("Beta", now - day)
        ]}
        currentSessionId={null}
        query="billing"
        onSelect={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(screen.getByText("Alpha")).toBeInTheDocument()
    expect(screen.queryByText("Beta")).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it("invites creating a chat when there are none", () => {
    const onCreate = vi.fn()
    render(
      <FilteredList
        sessions={[]}
        currentSessionId={null}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onCreate={onCreate}
      />
    )

    expect(
      screen.getByText("sessions.selector.no_sessions")
    ).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "sessions.selector.create_new" })
    )
    expect(onCreate).toHaveBeenCalledTimes(1)
  })
})
