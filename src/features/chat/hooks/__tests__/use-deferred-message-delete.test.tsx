import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MESSAGE_DELETE_UNDO_MS,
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

  it("commits early on flush and on pagehide, once each", () => {
    const deleteMessage = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useDeferredMessageDelete(deleteMessage))

    act(() => result.current.schedule(2, [2]))
    act(() => result.current.flush())
    expect(deleteMessage).toHaveBeenCalledWith(2)

    act(() => result.current.schedule(5, [5]))
    act(() => {
      window.dispatchEvent(new Event("pagehide"))
    })
    expect(deleteMessage).toHaveBeenCalledWith(5)
    act(() => {
      vi.advanceTimersByTime(MESSAGE_DELETE_UNDO_MS * 2)
    })
    expect(deleteMessage).toHaveBeenCalledTimes(2)
  })
})
