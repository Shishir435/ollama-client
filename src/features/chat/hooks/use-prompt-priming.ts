import type { ModelsPrimePromptRequest } from "@ollama-client/contracts/model-rpc"
import { RpcMethod } from "@ollama-client/contracts/rpc"
import { useEffect, useState } from "react"
import { contextSwitchesSaved } from "@/features/chat/hooks/use-chat-context-switch"
import { logger } from "@/lib/logger"
import { extensionRpcClient } from "@/protocol/extension-client"

/** Long enough that a quick "hi" and Enter never starts a read. */
const PAUSE_MS = 600

/**
 * Has the worker read the start of the next prompt once the user pauses in a
 * draft, and stops it when the draft is sent, cleared or moved elsewhere.
 * Typing on does not stop it: the draft is not part of what is read.
 *
 * `request` is null while there is nothing to read ahead for.
 */
export const usePromptPriming = (
  input: string,
  request: ModelsPrimePromptRequest | null
) => {
  const [paused, setPaused] = useState(false)
  const drafting = request !== null && input.trim().length > 0

  useEffect(() => {
    if (!drafting) return
    const timer = setTimeout(() => setPaused(true), PAUSE_MS)
    return () => clearTimeout(timer)
  }, [drafting, input])

  useEffect(() => {
    if (!drafting) return
    return () => setPaused(false)
  }, [drafting])

  /** By value: the same draft state must not restart the read on a re-render. */
  const wanted = drafting && paused ? JSON.stringify(request) : null

  useEffect(() => {
    if (!wanted) return
    const controller = new AbortController()
    void (async () => {
      /** The worker reads the chat's saved switches, which decide its tools. */
      await contextSwitchesSaved()
      if (controller.signal.aborted) return
      await extensionRpcClient.call(
        RpcMethod.ModelsPrimePrompt,
        JSON.parse(wanted) as ModelsPrimePromptRequest,
        { signal: controller.signal }
      )
    })().catch((error) => {
      if (!controller.signal.aborted)
        logger.debug("Early prompt read failed", "usePromptPriming", { error })
    })
    return () => controller.abort()
  }, [wanted])
}
