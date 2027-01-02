import { createAppError } from "@/lib/error-utils"

export const fileLimitReached = (limit: number) =>
  createAppError(`Maximum embeddings per file (${limit}) reached`, {
    kind: "validation"
  })
