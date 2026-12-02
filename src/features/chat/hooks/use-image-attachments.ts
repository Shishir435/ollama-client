import { useCallback } from "react"
import { DRAFT_SCOPE, useScopedState } from "@/hooks/use-scoped-state"
import {
  HEIC_EXTENSION_PATTERN,
  HEIC_MIME_TYPES,
  SUPPORTED_IMAGE_MIME_TYPES
} from "@/lib/constants"
import { stripDataUrlPrefix } from "@/lib/image-utils"
import type { ImageAttachment } from "@/types"

export type ImageRejectReason = "type" | "size" | "heic"

interface UseImageAttachmentsOptions {
  maxSizeBytes: number
  onReject?: (reason: ImageRejectReason, file: File) => void
  /** The chat the staged images belong to; each chat keeps its own. */
  scope?: string
  /** True when `scope` was just created from the no-chat composer and takes over its images. */
  adoptDraft?: boolean
}

const NO_IMAGES: ImageAttachment[] = []

const isSupportedImage = (type: string): boolean =>
  (SUPPORTED_IMAGE_MIME_TYPES as readonly string[]).includes(type)

const isHeic = (file: File): boolean =>
  (HEIC_MIME_TYPES as readonly string[]).includes(file.type) ||
  HEIC_EXTENSION_PATTERN.test(file.name)

const readFileAsBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(stripDataUrlPrefix(String(reader.result)))
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read"))
    reader.readAsDataURL(file)
  })

/**
 * Holds the images staged in the composer. Validates type + size against a
 * configurable cap and reads accepted files into base64 `ImageAttachment`s.
 */
export const useImageAttachments = ({
  maxSizeBytes,
  onReject,
  scope = DRAFT_SCOPE,
  adoptDraft = false
}: UseImageAttachmentsOptions) => {
  const { scoped, setByScope, resolveScope } = useScopedState<
    ImageAttachment[]
  >(scope, adoptDraft)
  const images = scoped ?? NO_IMAGES

  // Validate + read one file into an ImageAttachment, or null. Does NOT stage it
  // — callers that want it staged use addFiles. `notify` controls the onReject
  // toast: pass false for silent paths (e.g. auto screenshot on send).
  const fileToAttachment = useCallback(
    async (file: File, notify = true): Promise<ImageAttachment | null> => {
      const reject = (reason: ImageRejectReason) => {
        if (notify) onReject?.(reason, file)
      }
      if (isHeic(file)) {
        reject("heic")
        return null
      }
      if (!isSupportedImage(file.type)) {
        reject("type")
        return null
      }
      if (file.size > maxSizeBytes) {
        reject("size")
        return null
      }
      let base64: string
      try {
        base64 = await readFileAsBase64(file)
      } catch {
        reject("type")
        return null
      }
      return {
        imageId: `img-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        base64
      }
    },
    [maxSizeBytes, onReject]
  )

  /** Images land in the chat they were added in, even if the user has left it while they were read. */
  const addFiles = useCallback(
    async (files: File[]) => {
      const startedIn = scope
      const accepted: ImageAttachment[] = []
      for (const file of files) {
        const attachment = await fileToAttachment(file)
        if (attachment) accepted.push(attachment)
      }
      if (accepted.length > 0) {
        const target = resolveScope(startedIn)
        setByScope((prev) => {
          const next = new Map(prev)
          next.set(target, [...(prev.get(target) ?? NO_IMAGES), ...accepted])
          return next
        })
      }
    },
    [fileToAttachment, scope, setByScope, resolveScope]
  )

  /** A send clears what it took after the user may have moved on, so it looks in every chat. */
  const remove = useCallback(
    (imageId: string) => {
      setByScope((prev) => {
        const next = new Map(prev)
        for (const [key, list] of prev) {
          if (!list.some((img) => img.imageId === imageId)) continue
          const rest = list.filter((img) => img.imageId !== imageId)
          if (rest.length > 0) next.set(key, rest)
          else next.delete(key)
        }
        return next
      })
    },
    [setByScope]
  )

  const clear = useCallback(() => {
    setByScope((prev) => {
      const next = new Map(prev)
      next.delete(scope)
      return next
    })
  }, [scope, setByScope])

  return { images, addFiles, fileToAttachment, remove, clear }
}
