import { useEffect, useRef, useState } from "react"
import {
  hasOwnSources,
  resolveRetrievalPolicy,
  savedLeafId
} from "@/application/context/retrieval-policy"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"
import { useWorkspace } from "@/features/workspaces/store"
import { useSetting } from "@/hooks/use-setting"
import { onVectorChangeElsewhere } from "@/lib/embeddings/vector-change-signal"
import { logger } from "@/lib/logger"
import { KNOWLEDGE_SETTINGS } from "@/lib/storage/knowledge-settings"
import type { ChatMessage } from "@/types"

const RELOAD_DELAY_MS = 250

/**
 * Whether questions in this chat are answered from its files or a knowledge
 * set, by the same rule the background uses. Undefined until that is known.
 */
export const useHasOwnSources = (
  messages: ChatMessage[]
): boolean | undefined => {
  const { currentSessionId } = useChatSessions(false)
  const [knowledge] = useChatContextSwitch("knowledge")
  const [activeSet] = useSetting(KNOWLEDGE_SETTINGS.ACTIVE_SET)
  const workspace = useWorkspace()
  const scope = JSON.stringify([
    currentSessionId,
    knowledge,
    activeSet,
    workspace?.knowledgeSetId
  ])
  /** Every word of an answer makes new messages; only a new one matters here. */
  const leafId = savedLeafId(messages)
  const latest = useRef(messages)
  useEffect(() => {
    latest.current = messages
  }, [messages])
  /** Kept with what it was read for, so another chat never shows this answer. */
  const [read, setRead] = useState<{ scope: string; own: boolean }>()

  useEffect(() => {
    let request = 0
    const load = () => {
      const id = ++request
      void resolveRetrievalPolicy({
        ...(currentSessionId ? { sessionId: currentSessionId } : {}),
        memoryEnabled: false,
        groundedOnlyMode: false,
        messages: latest.current
      })
        .then((policy) => {
          if (id === request) setRead({ scope, own: hasOwnSources(policy) })
        })
        .catch((error) => {
          logger.warn(
            "The chat's sources could not be read",
            "useHasOwnSources",
            { error }
          )
        })
    }
    load()
    /** A file removed in the library is no longer searched. Indexing reports often. */
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = onVectorChangeElsewhere(() => {
      clearTimeout(timer)
      timer = setTimeout(load, RELOAD_DELAY_MS)
    })
    return () => {
      request = -1
      clearTimeout(timer)
      unsubscribe()
    }
  }, [scope, leafId, currentSessionId])

  return read?.scope === scope ? read.own : undefined
}
