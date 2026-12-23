import { z } from "zod"
import { ChatMessageSchema } from "./chat"
import { ContextFileInputSchema } from "./context-file"
import { PageDocumentSchema, PageIdentitySchema } from "./context-page"

export { ContextFileInputSchema } from "./context-file"
export {
  type PageDocument,
  type PageIdentity,
  PageIdentitySchema
} from "./context-page"

export type ContextFileInput = z.infer<typeof ContextFileInputSchema>

/** Immutable upper bound on the stores a turn may retrieve from. */
export const RetrievalPolicySchema = z.object({
  memoryEnabled: z.boolean(),
  ragEnabled: z.boolean(),
  groundedOnlyMode: z.boolean(),
  fileIds: z.array(z.string()),
  knowledgeSetId: z.string().optional(),
  /**
   * The chat the policy was resolved for. Re-checks read that chat's own
   * knowledge switch; a policy without one re-checks the device default.
   */
  sessionId: z.string().optional()
})
export type RetrievalPolicy = z.infer<typeof RetrievalPolicySchema>

/** References and constraints for replay; no past request bodies are retained. */
export const ContextSelectionSchema = z.object({
  policy: RetrievalPolicySchema,
  hasTabContext: z.boolean(),
  /** Pages in the prompt. Without `hasTabContext` they come from earlier in the chat. */
  tabs: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        revision: z.string(),
        page: PageIdentitySchema.optional()
      })
    )
    .max(100),
  maxTabContextChars: z.number(),
  maxRagContextChars: z.number()
})
export type ContextSelection = z.infer<typeof ContextSelectionSchema>

/**
 * Persistable context-build command. Callback, toast, browser, and other
 * application-only state is deliberately excluded so a suspended background
 * runtime can resume the same turn from this value alone.
 */
export const DurableContextOptionsSchema = z.object({
  replayOfUserMessageId: z.number().int().positive().optional(),
  /** Set when that message is an edit: the message it was edited from. */
  editedFromMessageId: z.number().int().positive().optional(),
  rawInput: z.string(),
  files: z.array(ContextFileInputSchema).optional(),
  messages: z.array(ChatMessageSchema),
  hasTabContext: z.boolean(),
  contextText: z.string(),
  tabDocuments: z.array(PageDocumentSchema),
  memoryEnabled: z.boolean(),
  maxTabContextChars: z.number(),
  maxRagContextChars: z.number(),
  groundedOnlyMode: z.boolean(),
  retrievalToolsActive: z.boolean().optional(),
  selectedModel: z.string(),
  selectedModelRef: z
    .object({
      providerId: z.string(),
      modelId: z.string()
    })
    .nullable(),
  customModel: z.string().optional(),
  /** Active tab in the side panel’s window at send time. */
  browserTabId: z.number().int().nonnegative().optional()
})

/** Persisted context shape before application message normalization. */
export type DurableContextOptionsParsed = z.infer<
  typeof DurableContextOptionsSchema
>

/** Parse a persisted context command without application environment access. */
export const parseDurableContextOptions = (
  value: unknown
): DurableContextOptionsParsed => DurableContextOptionsSchema.parse(value)
