import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { browser } from "@/lib/browser-api"
import type { ChatFilePart } from "@/lib/chat-import/open-file"
import type {
  ChatImportCounts,
  ChatImportOutcome
} from "@/lib/chat-import/run-import"
import type { ChatImportErrorCode } from "@/lib/chat-import/types"
import { MESSAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"

export type ChatImportState =
  | { step: "idle" }
  | { step: "opening" }
  | { step: "reading"; progress: number }
  | { step: "review"; found: ChatImportCounts }
  | { step: "importing"; progress: number }
  | { step: "done"; outcome: ChatImportOutcome }
  | { step: "error"; code: ChatImportErrorCode }

/** Panels keep their own chat list; tell the open ones it grew. */
const announceNewChats = async (): Promise<void> => {
  try {
    await browser.runtime.sendMessage({
      type: MESSAGE_KEYS.APP.CHATS_IMPORTED
    })
  } catch (error) {
    logger.debug("No open panel heard about the import", "ChatImport", {
      error
    })
  }
}

/**
 * Open a picked file, read what is in it, and import it once the user agrees.
 * A backup is handed to `onBackup`, whose restore replaces data and has its own
 * confirmation.
 */
export const useChatImport = (onBackup: (file: File) => void) => {
  const { t } = useTranslation()
  const [state, setState] = useState<ChatImportState>({ step: "idle" })
  const parts = useRef<ChatFilePart[]>([])
  const running = useRef<AbortController | null>(null)

  useEffect(() => () => running.current?.abort(), [])

  const options = useCallback(
    (step: "reading" | "importing", signal: AbortSignal) => ({
      signal,
      text: {
        untitled: t("settings.chat_import.untitled"),
        placeholder: (kind: string, name?: string) =>
          name
            ? t("settings.chat_import.placeholder.file_named", { name })
            : t(`settings.chat_import.placeholder.${kind}`)
      },
      onProgress: (fraction: number) => {
        const progress = Math.floor(fraction * 100)
        setState((current) =>
          current.step !== step || current.progress === progress
            ? current
            : { step, progress }
        )
      }
    }),
    [t]
  )

  const open = useCallback(
    async (file: File) => {
      running.current?.abort()
      const controller = new AbortController()
      running.current = controller
      const { signal } = controller
      setState({ step: "opening" })
      try {
        const { openImportFile } = await import("@/lib/chat-import/open-file")
        const opened = await openImportFile(file)
        if (signal.aborted) return
        if (opened.kind === "backup") {
          setState({ step: "idle" })
          onBackup(file)
          return
        }
        parts.current = opened.parts
        setState({ step: "reading", progress: 0 })
        const { scanChatExport } = await import("@/lib/chat-import/run-import")
        const found = await scanChatExport(
          opened.parts,
          options("reading", signal)
        )
        if (!signal.aborted) setState({ step: "review", found })
      } catch (error) {
        if (signal.aborted) return
        const { ChatImportError } = await import("@/lib/chat-import/types")
        logger.warn("Import file could not be read", "ChatImport", { error })
        setState({
          step: "error",
          code: error instanceof ChatImportError ? error.code : "unreadable"
        })
      }
    },
    [onBackup, options]
  )

  const start = useCallback(
    async (memory: boolean) => {
      const controller = new AbortController()
      running.current = controller
      setState({ step: "importing", progress: 0 })
      const { importChatExport } = await import("@/lib/chat-import/run-import")
      const outcome = await importChatExport(parts.current, {
        ...options("importing", controller.signal),
        memory
      })
      parts.current = []
      if (outcome.chats > 0) {
        await announceNewChats()
        if (memory) {
          const { requestMessageIndexing } =
            await import("@/protocol/embedding-client")
          await requestMessageIndexing([]).catch((error: unknown) =>
            logger.warn(
              "Imported chats wait for the next index run",
              "ChatImport",
              {
                error
              }
            )
          )
        }
      }
      setState({ step: "done", outcome })
    },
    [options]
  )

  /** Stops an import where it is; anywhere else it closes the dialog. */
  const cancel = useCallback(() => {
    running.current?.abort()
    setState((current) => {
      if (current.step === "importing") return current
      parts.current = []
      return { step: "idle" }
    })
  }, [])

  return { state, open, start, cancel }
}
