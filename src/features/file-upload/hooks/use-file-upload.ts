import { useCallback, useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import {
  IngestionClient,
  IngestionFailureError,
  IngestionObservationError
} from "@/application/ingestion/ingestion-client"
import { useWorkspace } from "@/features/workspaces/store"
import { DRAFT_SCOPE, useScopedState } from "@/hooks/use-scoped-state"
import { useSetting } from "@/hooks/use-setting"
import { anySignal } from "@/lib/any-signal"
import { DEFAULT_FILE_UPLOAD_CONFIG } from "@/lib/constants"
import { vectorStorageFullLimit } from "@/lib/embeddings/vector-storage-full"
import { pdfFailureCode } from "@/lib/file-processors/pdf-failure"
import type {
  FileProcessingState,
  ProcessedFile
} from "@/lib/file-processors/types"
import { logger } from "@/lib/logger"
import { SETTINGS } from "@/lib/storage/settings"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import {
  FileUploadValidationError,
  validateFileForUpload
} from "./file-upload-pipeline"
import { createUploadLimiter } from "./upload-limiter"

/** Files ingested at once; the rest wait their turn in submission order. */
export const UPLOAD_CONCURRENCY = 2

export interface UseFileUploadOptions {
  onFileProcessed?: (file: ProcessedFile) => void
  onError?: (error: Error) => void
  maxFileSize?: number
  /**
   * The chat these files are staged for. Each scope keeps its own list, and a
   * file still being read finishes into the scope it was added in.
   */
  scope?: string
  /** True when `scope` was just created from the no-chat composer and takes over its files. */
  adoptDraft?: boolean
}

type ScopedStates = Map<File, FileProcessingState>
const NO_STATES: ScopedStates = new Map()

const buildSubmittedStates = (
  files: File[],
  maxFileSize: number,
  onError: ((error: Error) => void) | undefined,
  displayError: (error: unknown) => string
): Map<File, FileProcessingState> => {
  const submittedStates = new Map<File, FileProcessingState>()
  for (const file of files) {
    const error = validateFileForUpload(file, maxFileSize)
    if (error) {
      submittedStates.set(file, {
        file,
        status: "error",
        error: displayError(error)
      })
      onError?.(error)
      continue
    }
    submittedStates.set(file, { file, status: "queued" })
  }
  return submittedStates
}

const mergeProcessingStates = (
  previous: Map<File, FileProcessingState>,
  submitted: Map<File, FileProcessingState>
): Map<File, FileProcessingState> => {
  const next = new Map(previous)
  for (const [file, state] of submitted) next.set(file, state)
  return next
}

/** The ingestion failure as the user should read it: a known code in their language, anything else as recorded. */
const ingestionFailureMessage = (
  message: string,
  t: (key: string, values?: Record<string, unknown>) => string
): string => {
  const pdfCode = pdfFailureCode(message)
  if (pdfCode) return t(`file_upload.errors.pdf_${pdfCode}`)
  const max = vectorStorageFullLimit(message)
  return max === undefined
    ? message
    : t("file_upload.errors.storage_full", { max })
}

export function useFileUpload(options: UseFileUploadOptions = {}) {
  const observation = useRef(new AbortController())
  useEffect(() => {
    observation.current = new AbortController()
    return () => observation.current.abort()
  }, [])
  const { t } = useTranslation()
  const displayError = useCallback(
    (error: unknown) =>
      error instanceof FileUploadValidationError
        ? t(`file_upload.errors.${error.reason}`, {
            name: error.fileName,
            max: error.maxMb
          })
        : error instanceof IngestionObservationError
          ? t("errors.rpc.timeout")
          : error instanceof IngestionFailureError
            ? ingestionFailureMessage(error.message, t)
            : t("file_upload.errors.processing_failed"),
    [t]
  )
  const [config] = useSetting(SETTINGS.FILE_UPLOAD_CONFIG)
  const workspace = useWorkspace()
  const safeConfig = config || DEFAULT_FILE_UPLOAD_CONFIG
  const {
    onFileProcessed,
    onError,
    maxFileSize = safeConfig.maxFileSize,
    scope = DRAFT_SCOPE,
    adoptDraft = false
  } = options

  const {
    scoped,
    setByScope: setStatesByScope,
    resolveScope
  } = useScopedState<ScopedStates>(scope, adoptDraft)
  const processingStates = scoped ?? NO_STATES

  /**
   * Files the user removed, and the controller each running file answers to.
   * Removing a chip has to stop the work and keep it stopped: without this a
   * resolving ingestion wrote its state back and the chip reattached itself.
   */
  const removed = useRef(new WeakSet<File>())
  const controllers = useRef(new Map<File, AbortController>())
  /** Shared by every `processFiles` call, so two quick drops still run two at a time. */
  const limiter = useRef(createUploadLimiter(UPLOAD_CONCURRENCY))

  const setFileState = useCallback(
    (file: File, state: Omit<FileProcessingState, "file">) => {
      if (removed.current.has(file)) return
      /** A `File` is unique, so the state is found wherever its chat is now, not where it is shown. */
      setStatesByScope((previous) => {
        for (const [key, states] of previous) {
          if (!states.has(file)) continue
          const nextStates = new Map(states)
          nextStates.set(file, { file, ...state } as FileProcessingState)
          return new Map(previous).set(key, nextStates)
        }
        return previous
      })
    },
    [setStatesByScope]
  )

  const processFile = useCallback(
    async (file: File): Promise<void> => {
      if (removed.current.has(file)) return
      const controller = new AbortController()
      controllers.current.set(file, controller)
      const signal = anySignal([observation.current.signal, controller.signal])
      /**
       * The file is sendable once extracted; indexing for search carries on
       * in the background and reports here. The controller stays registered
       * while it runs so removing the chip cancels it and its vectors.
       */
      let indexing: FileProcessingState["indexing"]
      let ready: ProcessedFile | undefined
      let indexingInFlight = false
      const progress = safeConfig.showEmbeddingProgress ? 100 : undefined
      try {
        signal.throwIfAborted()
        setFileState(file, { status: "processing" })
        const result = await IngestionClient.submitFile(file, {
          autoEmbed: !workspace?.localOnly && safeConfig.autoEmbedFiles,
          ...(workspace && { knowledgeSetId: workspace.knowledgeSetId }),
          signal,
          cancelSignal: controller.signal,
          onIndexing: (next, failure) => {
            indexing = next
            indexingInFlight = next === "pending"
            if (next === "failed")
              logger.warn("File indexing failed", "useFileUpload", { failure })
            if (
              !indexingInFlight &&
              controllers.current.get(file) === controller
            )
              controllers.current.delete(file)
            if (ready && !signal.aborted)
              setFileState(file, {
                status: "success",
                progress,
                result: ready,
                indexing
              })
          },
          onStatus: () => {
            if (signal.aborted || !safeConfig.showEmbeddingProgress) return
            /** No percentage is reported yet, so none is claimed: the bar stays indeterminate. */
            setFileState(file, { status: "processing" })
          }
        })

        if (signal.aborted || removed.current.has(file)) return
        ready = result
        setFileState(file, {
          status: "success",
          progress,
          result,
          ...(indexing && { indexing })
        })
        onFileProcessed?.(result)
      } catch (error) {
        if (signal.aborted || removed.current.has(file)) return
        logger.error("File ingestion failed", "useFileUpload", { error })
        const errorMessage = displayError(error)
        setFileState(file, { status: "error", error: errorMessage })
        onError?.(new Error(errorMessage))
      } finally {
        if (!indexingInFlight && controllers.current.get(file) === controller) {
          controllers.current.delete(file)
        }
      }
    },
    [
      onFileProcessed,
      onError,
      displayError,
      workspace,
      safeConfig.autoEmbedFiles,
      safeConfig.showEmbeddingProgress,
      setFileState
    ]
  )

  const processFiles = useCallback(
    async (files: FileList | File[]) => {
      /** Reading a file goes through stored bytes, text and passages. */
      if (isTemporaryChatId(scope)) {
        onError?.(new Error(t("temporary_chat.files_off")))
        return
      }
      const fileArray = Array.from(files)
      for (const file of fileArray) removed.current.delete(file)
      const submittedStates = buildSubmittedStates(
        fileArray,
        maxFileSize,
        onError
          ? (error) => onError(new Error(displayError(error)))
          : undefined,
        displayError
      )
      const startedIn = scope
      setStatesByScope((previous) => {
        const target = resolveScope(startedIn)
        return new Map(previous).set(
          target,
          mergeProcessingStates(
            previous.get(target) ?? NO_STATES,
            submittedStates
          )
        )
      })

      const runnable = fileArray.filter(
        (file) => submittedStates.get(file)?.status !== "error"
      )
      await Promise.all(
        runnable.map((file) =>
          limiter.current(async () => {
            /**
             * Re-checked at the turn, not at submission: the user may have
             * removed the chip, or left, while it waited behind another file.
             */
            if (observation.current.signal.aborted) return
            if (removed.current.has(file)) return
            await processFile(file)
          })
        )
      )
    },
    [
      maxFileSize,
      onError,
      processFile,
      displayError,
      t,
      scope,
      setStatesByScope,
      resolveScope
    ]
  )

  const clearProcessingState = useCallback(
    (file: File) => {
      removed.current.add(file)
      controllers.current.get(file)?.abort()
      setStatesByScope((previous) => {
        const next = new Map(previous)
        for (const [key, states] of previous) {
          if (!states.has(file)) continue
          const rest = new Map(states)
          rest.delete(file)
          if (rest.size > 0) next.set(key, rest)
          else next.delete(key)
        }
        return next
      })
    },
    [setStatesByScope]
  )

  /** Empties the chat on screen; another chat's staged files are not this call's to drop. */
  const clearAllProcessingStates = useCallback(() => {
    setStatesByScope((previous) => {
      for (const file of previous.get(scope)?.keys() ?? []) {
        removed.current.add(file)
        controllers.current.get(file)?.abort()
      }
      const next = new Map(previous)
      next.delete(scope)
      return next
    })
  }, [scope, setStatesByScope])

  /**
   * A sent file leaves the composer but its indexing does not stop: the
   * message already references it, so cancelling would delete the
   * registration and vectors the sent message still needs. Only the chip and
   * the tracking go; a later state write for it is ignored.
   */
  const releaseProcessingState = useCallback(
    (file: File) => {
      removed.current.add(file)
      controllers.current.delete(file)
      setStatesByScope((previous) => {
        const next = new Map(previous)
        for (const [key, states] of previous) {
          if (!states.has(file)) continue
          const rest = new Map(states)
          rest.delete(file)
          if (rest.size > 0) next.set(key, rest)
          else next.delete(key)
        }
        return next
      })
    },
    [setStatesByScope]
  )

  return {
    processFiles,
    processingStates: Array.from(processingStates.values()),
    clearProcessingState,
    releaseProcessingState,
    clearAllProcessingStates
  }
}

export type UseFileUploadReturn = ReturnType<typeof useFileUpload>
