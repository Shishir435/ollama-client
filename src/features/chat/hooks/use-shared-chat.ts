import { useEffect, useLayoutEffect, useRef } from "react"
import type { useChatStreaming } from "@/features/chat/hooks/use-chat-streaming"
import { useLoadStream } from "@/features/chat/stores/load-stream-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import {
  onChatsChangedElsewhere,
  syncFromStorage
} from "@/features/sessions/stores/session-sync"
import { logger } from "@/lib/logger"
import { getActiveTurnId } from "@/lib/repositories/turn-runs"
import type { ChatMessage } from "@/types"

const FOLLOW_DELAYS_MS = [100, 200, 400, 800, 1600, 3200, 6400]

type Streaming = Pick<
  ReturnType<typeof useChatStreaming>,
  "followStream" | "unfollowStream"
>

/**
 * Keeps one chat the same in every surface that shows it: the side panel, the
 * chat tab, and panels in other windows.
 *
 * Finished writes arrive as a change notice and are read back from storage. An
 * answer still being written is followed live from the background, whichever
 * surface started it, so this one also shows Stop and refuses a second send
 * that would branch off half an answer.
 */
export const useSharedChat = ({
  sessionId,
  messages,
  followStream,
  unfollowStream
}: Streaming & { sessionId: string | null; messages: ChatMessage[] }) => {
  const { isLoading, isStreaming } = useLoadStream()
  const busy = isLoading || isStreaming
  const missedWhileBusy = useRef(false)
  const busyRef = useRef(busy)
  const latest = useRef({ messages, followStream, unfollowStream })
  useLayoutEffect(() => {
    busyRef.current = busy
    latest.current = { messages, followStream, unfollowStream }
  })

  useEffect(() => {
    const read = (changed?: string) => {
      const noteIfBusy = () => {
        if (busyRef.current) missedWhileBusy.current = true
      }
      noteIfBusy()
      /** Sending while it reads makes it give way, so it is read again after. */
      void syncFromStorage(chatSessionStore, changed).then(noteIfBusy)
    }
    /** A page that closed mid-write never sent its notice. */
    const onVisible = () => {
      if (document.visibilityState === "visible") read()
    }
    const stop = onChatsChangedElsewhere(read)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [])

  useEffect(() => {
    if (busy || !missedWhileBusy.current) return
    missedWhileBusy.current = false
    void syncFromStorage(chatSessionStore)
  }, [busy])

  useEffect(() => () => latest.current.unfollowStream(), [sessionId])

  const last = messages.at(-1)
  const unfinishedId =
    !busy &&
    last?.role === "assistant" &&
    last.done === false &&
    typeof last.id === "number"
      ? last.id
      : undefined

  useEffect(() => {
    if (unfinishedId === undefined || !sessionId) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    /** The run is recorded just after its message, so the first looks can miss it. */
    const look = async (attempt: number) => {
      const turnId = await getActiveTurnId(sessionId, unfinishedId)
      if (cancelled) return
      if (turnId) {
        const { messages, followStream } = latest.current
        const index = messages.findIndex(({ id }) => id === unfinishedId)
        if (index === -1) return
        const generatedMessage = messages[index]
        const followed = followStream(turnId, {
          model: generatedMessage.model ?? "",
          messages: messages.slice(0, index),
          sessionId,
          generatedMessage
        })
        if (followed) return
      } else {
        await chatSessionStore
          .getState()
          .loadSessionMessages(sessionId, { refresh: true })
      }
      if (!cancelled) schedule(attempt + 1)
    }
    const schedule = (attempt: number) => {
      const delay = FOLLOW_DELAYS_MS[attempt]
      if (delay === undefined) return
      timer = setTimeout(() => {
        look(attempt).catch((error) =>
          logger.warn("Could not follow a running answer", "useSharedChat", {
            error
          })
        )
      }, delay)
    }
    schedule(0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [sessionId, unfinishedId])
}
