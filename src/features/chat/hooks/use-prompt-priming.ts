import type { ModelsPrimePromptRequest } from "@ollama-client/contracts/model-rpc"
import { RpcMethod } from "@ollama-client/contracts/rpc"
import { useEffect, useRef, useState } from "react"
import { contextSwitchesSaved } from "@/features/chat/hooks/use-chat-context-switch"
import { summaryPageIssue } from "@/features/chat/lib/summary-page"
import {
  chatInputStore,
  useChatInputStore
} from "@/features/chat/stores/chat-input-store"
import { logger } from "@/lib/logger"
import { PRIMED_FOR_MS } from "@/lib/prompt-priming"
import { extensionRpcClient } from "@/protocol/extension-client"

/** Long enough that a quick "hi" and Enter never starts a read. */
const PAUSE_MS = 600

/**
 * Has the worker read the start of the next prompt once the user pauses in a
 * draft, and stops it when the draft is sent, cleared or moved elsewhere.
 * Typing on does not stop it: the draft is not part of what is read. A long
 * draft is read for again once the server may have forgotten, but only while
 * the user is typing: one left open must not keep a model in memory.
 *
 * `request` is null while there is nothing to read ahead for. `stagedPageUrl`
 * is the page put in the draft, which is checked as a send would check it.
 *
 * Each key is watched outside React: this runs in the chat's root, which would
 * otherwise redraw for every letter typed.
 */
export const usePromptPriming = (
  request: ModelsPrimePromptRequest | null,
  stagedPageUrl?: string
) => {
  /** Counts the reads this draft has asked for; zero until the first pause. */
  const [round, setRound] = useState(0)
  const finishedAt = useRef<number | null>(null)
  const hasDraft = useChatInputStore((state) => state.input.trim().length > 0)
  const drafting = request !== null && hasDraft

  useEffect(() => {
    if (!drafting) return
    const paused = () => {
      const forgotten =
        finishedAt.current !== null &&
        Date.now() - finishedAt.current >= PRIMED_FOR_MS
      if (forgotten) finishedAt.current = null
      setRound((current) => (forgotten ? current + 1 : current || 1))
    }
    let timer = setTimeout(paused, PAUSE_MS)
    const stopWatching = chatInputStore.subscribe((state, previous) => {
      if (state.input === previous.input) return
      clearTimeout(timer)
      timer = setTimeout(paused, PAUSE_MS)
    })
    return () => {
      stopWatching()
      clearTimeout(timer)
    }
  }, [drafting])

  useEffect(() => {
    if (!drafting) return
    return () => setRound(0)
  }, [drafting])

  /** By value: the same draft state must not restart the read on a re-render. */
  const wanted = drafting && round > 0 ? JSON.stringify(request) : null

  useEffect(() => {
    if (!wanted || round === 0) return
    finishedAt.current = null
    const controller = new AbortController()
    void (async () => {
      /** The worker reads the chat's saved switches, which decide its tools. */
      await contextSwitchesSaved()
      if (controller.signal.aborted) return
      const reading = JSON.parse(wanted) as ModelsPrimePromptRequest
      /** A send would refuse this page, so none of it may reach the model now. */
      if (
        reading.page &&
        stagedPageUrl &&
        (await summaryPageIssue(reading.sessionId ?? null, stagedPageUrl))
      )
        return
      if (controller.signal.aborted) return
      await extensionRpcClient.call(RpcMethod.ModelsPrimePrompt, reading, {
        signal: controller.signal
      })
    })()
      .catch((error) => {
        if (!controller.signal.aborted)
          logger.debug("Early prompt read failed", "usePromptPriming", {
            error
          })
      })
      .finally(() => {
        if (!controller.signal.aborted) finishedAt.current = Date.now()
      })
    return () => controller.abort()
  }, [wanted, round, stagedPageUrl])
}
