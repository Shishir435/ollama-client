import { act, render } from "@testing-library/react"
import { forwardRef, useEffect, useImperativeHandle } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChatMessage } from "@/types"
import { ChatMessageList } from "../chat-message-list"

const virtuoso = vi.hoisted(() => {
  const shown = { firstItemIndex: 0, data: [] as ChatMessage[] }
  return {
    scrollToIndex: vi.fn(),
    shown,
    record: (firstItemIndex: number, data: ChatMessage[]) => {
      shown.firstItemIndex = firstItemIndex
      shown.data = data
    }
  }
})

vi.mock("react-virtuoso", () => ({
  Virtuoso: forwardRef(
    (
      props: { firstItemIndex: number; data: ChatMessage[] },
      ref: React.Ref<unknown>
    ) => {
      useImperativeHandle(ref, () => ({
        scrollToIndex: virtuoso.scrollToIndex
      }))
      /** Recorded after each commit, as the rows Virtuoso is showing. */
      useEffect(() => {
        virtuoso.record(props.firstItemIndex, props.data)
      })
      return null
    }
  )
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [undefined, vi.fn()]
}))

vi.mock("../chat-message-bubble", () => ({ ChatMessageBubble: () => null }))

const message = (id: number): ChatMessage => ({
  id,
  role: id % 2 ? "user" : "assistant",
  content: `message ${id}`,
  timestamp: id
})
/** Pages share message objects, as the store's prepend does; that is what marks a prepend. */
const pool = Array.from({ length: 21 }, (_, i) => message(i + 1))
const range = (from: number, to: number) => pool.slice(from - 1, to)

const props = {
  isLoading: false,
  isStreaming: false,
  onRegenerate: vi.fn(),
  onUpdateMessage: vi.fn(),
  onForkMessage: vi.fn(),
  onDeleteMessage: vi.fn(),
  onResolvePermission: vi.fn(),
  hasMore: true,
  onLoadMore: vi.fn()
}

/** The row Virtuoso would scroll to, read back through the index it was given. */
const scrolledTo = () => {
  const { index } = virtuoso.scrollToIndex.mock.calls.at(-1)![0]
  return virtuoso.shown.data[index - virtuoso.shown.firstItemIndex]?.id
}

describe("ChatMessageList search highlight", () => {
  beforeEach(() => {
    virtuoso.scrollToIndex.mockClear()
  })

  it("scrolls to an older hit on the first and the second opening", () => {
    const newest = range(11, 20)
    const { rerender } = render(
      <ChatMessageList {...props} messages={newest} highlightedMessage={null} />
    )

    /** First opening: an older page is read in, then the hit is highlighted. */
    const paged = range(1, 20)
    const first = { ...message(3) }
    rerender(
      <ChatMessageList {...props} messages={paged} highlightedMessage={null} />
    )
    rerender(
      <ChatMessageList {...props} messages={paged} highlightedMessage={first} />
    )
    expect(virtuoso.scrollToIndex).toHaveBeenCalledTimes(1)
    expect(scrolledTo()).toBe(3)

    /**
     * Second opening of the same hit: the chat reloads its newest page, pages
     * back again, and the new highlight lands in the same commit as the page.
     */
    rerender(
      <ChatMessageList
        {...props}
        messages={newest}
        highlightedMessage={first}
      />
    )
    act(() => {
      rerender(
        <ChatMessageList
          {...props}
          messages={range(1, 20)}
          highlightedMessage={{ ...message(3) }}
        />
      )
    })
    expect(virtuoso.scrollToIndex).toHaveBeenCalledTimes(2)
    expect(scrolledTo()).toBe(3)
  })

  it("waits for the hit to be loaded before scrolling to it", () => {
    const hit = { ...message(4) }
    const { rerender } = render(
      <ChatMessageList
        {...props}
        messages={range(11, 20)}
        highlightedMessage={hit}
      />
    )
    expect(virtuoso.scrollToIndex).not.toHaveBeenCalled()

    rerender(
      <ChatMessageList
        {...props}
        messages={range(1, 20)}
        highlightedMessage={hit}
      />
    )
    expect(scrolledTo()).toBe(4)

    rerender(
      <ChatMessageList
        {...props}
        messages={range(1, 21)}
        highlightedMessage={hit}
      />
    )
    expect(virtuoso.scrollToIndex).toHaveBeenCalledTimes(1)
  })
})
