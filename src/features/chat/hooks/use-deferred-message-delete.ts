import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "@/hooks/use-toast"

/** How long Undo stays available before the messages are really deleted. */
export const MESSAGE_DELETE_UNDO_MS = 8000

type MessageId = number | string

/**
 * Delete a message, and everything below it, after a short Undo window.
 *
 * Deleting a message removes its whole subtree, so nothing can be put back
 * afterwards. The rows are hidden at once instead and the real delete runs
 * when the window closes, unless Undo came first, mirroring a chat's delete.
 * Whatever is still pending commits when the panel unloads, so a hidden
 * message never reappears on the next open; that runs inside `pagehide`, so
 * `deleteMessage` must hand its delete to the background before it first
 * yields. `flush` commits early, and every new turn awaits it first.
 */
export const useDeferredMessageDelete = (
  deleteMessage: (id: number) => Promise<void> | void
) => {
  const { t } = useTranslation()
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<MessageId>>(
    () => new Set()
  )
  const pending = useRef(
    new Map<
      number,
      { timer: ReturnType<typeof setTimeout>; hide: MessageId[] }
    >()
  )
  /** Deletes already handed to the store, which a flush must still wait for. */
  const running = useRef(new Map<number, Promise<MessageId[]>>())
  const deleteRef = useRef(deleteMessage)
  useEffect(() => {
    deleteRef.current = deleteMessage
  }, [deleteMessage])

  const unhide = useCallback((ids: MessageId[]) => {
    setHiddenIds((current) => {
      const next = new Set(current)
      for (const id of ids) next.delete(id)
      return next.size === current.size ? current : next
    })
  }, [])

  /** Starts one pending delete and resolves with the ids it removed. */
  const commit = useCallback(
    (id: number): Promise<MessageId[]> => {
      const inFlight = running.current.get(id)
      if (inFlight) return inFlight
      const entry = pending.current.get(id)
      if (!entry) return Promise.resolve([])
      clearTimeout(entry.timer)
      pending.current.delete(id)
      const done = (async () => {
        try {
          await deleteRef.current(id)
        } finally {
          running.current.delete(id)
          unhide(entry.hide)
        }
        return entry.hide
      })()
      running.current.set(id, done)
      return done
    },
    [unhide]
  )

  /** `hide` is every loaded message the delete will take with it. */
  const schedule = useCallback(
    (id: number, hide: MessageId[]) => {
      if (pending.current.has(id)) return
      setHiddenIds((current) => {
        const next = new Set(current)
        for (const hiddenId of hide) next.add(hiddenId)
        return next
      })
      toast({
        title: t("chat.actions.deleted"),
        duration: MESSAGE_DELETE_UNDO_MS,
        action: {
          label: t("sessions.delete.undo"),
          onClick: () => {
            const entry = pending.current.get(id)
            if (!entry) return
            clearTimeout(entry.timer)
            pending.current.delete(id)
            unhide(entry.hide)
          }
        }
      })
      pending.current.set(id, {
        hide,
        timer: setTimeout(() => void commit(id), MESSAGE_DELETE_UNDO_MS)
      })
    },
    [commit, t, unhide]
  )

  /**
   * Commits every pending delete, waits for those already running, and
   * resolves with every message id they removed. A new turn must await this
   * before it starts: the hidden messages are still in the tree, and the
   * session's leaf still points into them until the delete repairs it, so a
   * turn started first would attach under them and be deleted with them.
   */
  const flush = useCallback(async (): Promise<MessageId[]> => {
    const ids = new Set([...pending.current.keys(), ...running.current.keys()])
    const removed = await Promise.all([...ids].map((id) => commit(id)))
    return removed.flat()
  }, [commit])

  useEffect(() => {
    const onPageHide = () => void flush()
    window.addEventListener("pagehide", onPageHide)
    return () => {
      window.removeEventListener("pagehide", onPageHide)
      void flush()
    }
  }, [flush])

  return { hiddenIds, schedule, flush }
}

/** How long a turn waits for the render without the deleted messages before going ahead. */
const DELETE_RENDER_WAIT_MS = 1000

/**
 * Commits pending deletes before a turn, then waits for the render whose
 * `messages` no longer hold them. Each turn handler builds its request from
 * the `messages` it closed over, so a turn has to run on that later render's
 * handler, or the model is sent the history the user just deleted. A delete
 * that removed nothing loaded leaves no render to wait for, hence the cap.
 */
export const useAfterDeletes = (
  messages: ReadonlyArray<{ id?: MessageId }>,
  flush: () => Promise<MessageId[]>
) => {
  const latestMessages = useRef(messages)
  const waiters = useRef(new Set<() => void>())
  useEffect(() => {
    latestMessages.current = messages
    for (const check of waiters.current) check()
  })
  return useCallback(async () => {
    const removed = new Set(await flush())
    if (removed.size === 0) return
    await new Promise<void>((resolve) => {
      const settle = () => {
        waiters.current.delete(check)
        clearTimeout(fallback)
        resolve()
      }
      const check = () => {
        const stale = latestMessages.current.some(
          (message) => message.id !== undefined && removed.has(message.id)
        )
        if (!stale) settle()
      }
      const fallback = setTimeout(settle, DELETE_RENDER_WAIT_MS)
      waiters.current.add(check)
      check()
    })
  }, [flush])
}
