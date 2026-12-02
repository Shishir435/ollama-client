import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MESSAGE_DELETE_UNDO_MS,
  useAfterDeletes,
  useDeferredMessageDelete
} from "../use-deferred-message-delete"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const toastMock = vi.hoisted(() => vi.fn((_options: unknown) => ({ id: 1 })))
vi.mock("@/hooks/use-toast", () => ({ toast: toastMock }))

describe("useDeferredMessageDelete", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    toastMock.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it("hides the message and what follows it, then deletes when the window closes", async () => {
    const deleteMessage = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useDeferredMessageDelete(deleteMessage))

    act(() => result.current.schedule(2, [2, 3, 4]))
    expect([...result.current.hiddenIds]).toEqual([2, 3, 4])
    expect(deleteMessage).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(MESSAGE_DELETE_UNDO_MS)
    })
    expect(deleteMessage).toHaveBeenCalledOnce()
    expect(deleteMessage).toHaveBeenCalledWith(2)
    expect(result.current.hiddenIds.size).toBe(0)
  })

  it("restores every hidden message and never deletes on Undo", () => {
    const deleteMessage = vi.fn()
    const { result } = renderHook(() => useDeferredMessageDelete(deleteMessage))

    act(() => result.current.schedule(2, [2, 3]))
    const options = toastMock.mock.calls[0]?.[0] as {
      action: { onClick: () => void }
    }
    act(() => options.action.onClick())
    expect(result.current.hiddenIds.size).toBe(0)

    act(() => {
      vi.advanceTimersByTime(MESSAGE_DELETE_UNDO_MS * 2)
    })
    expect(deleteMessage).not.toHaveBeenCalled()
  })

  it("commits early on flush and on pagehide, once each", async () => {
    const deleteMessage = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useDeferredMessageDelete(deleteMessage))

    act(() => result.current.schedule(2, [2]))
    await act(() => result.current.flush())
    expect(deleteMessage).toHaveBeenCalledWith(2)

    act(() => result.current.schedule(5, [5]))
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"))
    })
    expect(deleteMessage).toHaveBeenCalledWith(5)
    act(() => {
      vi.advanceTimersByTime(MESSAGE_DELETE_UNDO_MS * 2)
    })
    expect(deleteMessage).toHaveBeenCalledTimes(2)
  })

  it("resolves flush only once the delete is stored, so a new turn cannot attach under it", async () => {
    let finish!: () => void
    const deleteMessage = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve))
    )
    const { result } = renderHook(() => useDeferredMessageDelete(deleteMessage))
    act(() => result.current.schedule(2, [2, 3]))

    let flushed = false
    let flushing!: Promise<void>
    act(() => {
      flushing = result.current.flush().then(() => {
        flushed = true
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(deleteMessage).toHaveBeenCalledWith(2)
    expect(flushed).toBe(false)

    await act(async () => {
      finish()
      await flushing
    })
    expect(flushed).toBe(true)
  })

  it("makes flush wait for a delete the timer already started, and report what it removed", async () => {
    let finish!: () => void
    const deleteMessage = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve))
    )
    const { result } = renderHook(() => useDeferredMessageDelete(deleteMessage))
    act(() => result.current.schedule(2, [2, 3]))
    act(() => {
      vi.advanceTimersByTime(MESSAGE_DELETE_UNDO_MS)
    })
    expect(deleteMessage).toHaveBeenCalledOnce()

    let removed: Array<number | string> | undefined
    let flushing!: Promise<void>
    act(() => {
      flushing = result.current.flush().then((ids) => {
        removed = ids
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(removed).toBeUndefined()

    await act(async () => {
      finish()
      await flushing
    })
    expect(removed).toEqual([2, 3])
    expect(deleteMessage).toHaveBeenCalledOnce()
  })
})

describe("useAfterDeletes", () => {
  it("lets a turn start only once the rendered messages no longer hold what was deleted", async () => {
    const flush = vi.fn().mockResolvedValue([2, 3])
    const { result, rerender } = renderHook(
      ({ messages }) => useAfterDeletes(messages, flush),
      { initialProps: { messages: [{ id: 1 }, { id: 2 }, { id: 3 }] } }
    )

    let started = false
    let waiting!: Promise<void>
    act(() => {
      waiting = result.current().then(() => {
        started = true
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(started).toBe(false)

    rerender({ messages: [{ id: 1 }] })
    await act(async () => {
      await waiting
    })
    expect(started).toBe(true)
  })

  it("starts at once when nothing was waiting to be deleted", async () => {
    const flush = vi.fn().mockResolvedValue([])
    const { result } = renderHook(() => useAfterDeletes([{ id: 1 }], flush))
    await expect(result.current()).resolves.toBeUndefined()
  })
})
