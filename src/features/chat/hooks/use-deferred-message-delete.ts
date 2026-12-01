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

  const commit = useCallback(
    async (id: number): Promise<void> => {
      const entry = pending.current.get(id)
      if (!entry) return
      clearTimeout(entry.timer)
      pending.current.delete(id)
      try {
        await deleteRef.current(id)
      } finally {
        unhide(entry.hide)
      }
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
   * Commits every pending delete and resolves once they are stored. A new turn
   * must await this before it starts: the hidden messages are still in the
   * tree, and the session's leaf still points into them until the delete
   * repairs it, so a turn started first would attach under them and be
   * deleted with them.
   */
  const flush = useCallback(
    () =>
      Promise.all(
        Array.from(pending.current.keys()).map((id) => commit(id))
      ).then(() => undefined),
    [commit]
  )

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
