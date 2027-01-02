import { z } from "zod"

/**
 * Delete one conversation: its runs, row, messages, files and vectors.
 *
 * One request for the whole delete, so a panel that closes right after
 * sending it cannot leave the chat half-deleted: the background finishes the
 * work whether or not the page that asked is still there to hear the answer.
 */
export const SessionsDeleteRequestSchema = z
  .object({ sessionId: z.string().min(1).max(200) })
  .strict()

export const SessionsDeleteResultSchema = z
  .object({ deleted: z.literal(true) })
  .strict()

export type SessionsDeleteRequest = z.infer<typeof SessionsDeleteRequestSchema>
export type SessionsDeleteResult = z.infer<typeof SessionsDeleteResultSchema>

/** Delete one message and every reply below it, for the same reason. */
export const SessionsDeleteMessageRequestSchema = z
  .object({ messageId: z.number().int().positive() })
  .strict()

/** `deleted` is null when the message was already gone. */
export const SessionsDeleteMessageResultSchema = z
  .object({
    deleted: z
      .object({
        sessionId: z.string(),
        messageIds: z.array(z.number().int()),
        repairedLeaf: z.boolean(),
        replacementLeafId: z.number().int().optional()
      })
      .strict()
      .nullable()
  })
  .strict()

export type SessionsDeleteMessageRequest = z.infer<
  typeof SessionsDeleteMessageRequestSchema
>
export type SessionsDeleteMessageResult = z.infer<
  typeof SessionsDeleteMessageResultSchema
>
