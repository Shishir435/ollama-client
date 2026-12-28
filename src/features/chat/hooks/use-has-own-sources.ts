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
import { logger } from "@/lib/logger"
import { KNOWLEDGE_SETTINGS } from "@/lib/storage/knowledge-settings"
import type { ChatMessage } from "@/types"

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
    let active = true
    void resolveRetrievalPolicy({
      ...(currentSessionId ? { sessionId: currentSessionId } : {}),
      memoryEnabled: false,
      groundedOnlyMode: false,
      messages: latest.current
    })
      .then((policy) => {
        if (active) setRead({ scope, own: hasOwnSources(policy) })
      })
      .catch((error) => {
        logger.warn(
          "The chat's sources could not be read",
          "useHasOwnSources",
          {
            error
          }
        )
      })
    return () => {
      active = false
    }
  }, [scope, leafId, currentSessionId])

  return read?.scope === scope ? read.own : undefined
}
