import { z } from "zod"
import { ContextFileInputSchema } from "./context-file"
import { PageDocumentSchema } from "./context-page"

/**
 * What a turn *did*, as opposed to what it said.
 *
 * Retrieval sources, tool executions and reasoning-trace events all end up
 * inside `ChatMessageMetrics`, which is why they live together: they are
 * written by the same turn, read by the same panels, and versioned as one.
 *
 * Everything here is presentation-safe by construction except the explicitly
 * app-owned permission resume snapshot. That snapshot is never rendered or
 * sent to a model; it temporarily retains user-selected context until the
 * blocked request starts and the recovery notice is deleted.
 */

const optionalString = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.string().optional()
)

const optionalNumber = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.number().optional()
)

const optionalBoolean = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.boolean().optional()
)

/** ---- Metrics (used inside messages and for SQLite parseMetrics) ---- */

const PassageCitationSchema = z.object({
  citationId: z.number().int().positive().optional(),
  page: z.number().int().positive().optional()
})

export const RagSourceSchema = PassageCitationSchema.extend({
  partial: z.boolean().optional(),
  id: z.union([z.number(), z.string()]),
  title: z.string(),
  content: z.string(),
  score: z.number(),
  source: z.string().optional(),
  chunkIndex: z.number().optional(),
  fileId: z.string().optional(),
  type: z.string().optional(),
  /** Who wrote a remembered chat message; absent for files and pages. */
  role: z.enum(["user", "assistant"]).optional()
})

/** Bounded source excerpt recorded with a generated answer. */
export const UsedContextChunkSchema = PassageCitationSchema.extend({
  partial: z.boolean().optional(),
  fileId: z.string().optional(),
  id: z.union([z.string(), z.number()]),
  title: z.string(),
  titleKey: z.string().optional(),
  excerpt: z.string(),
  score: z.number(),
  sectionPath: z.string().optional(),
  source: z.string().optional(),
  chunkIndex: z.number().optional()
})

/** Persistable, presentation-safe summary of one model tool execution. */
export const ToolRunSchema = z.object({
  toolId: z.string(),
  label: z.string(),
  displayNameKey: z.string().optional(),
  iconKey: z.string().optional(),
  category: z
    .enum([
      "browser",
      "knowledge",
      "files",
      "selection",
      "web",
      "system",
      "external"
    ])
    .optional(),
  risk: z.enum(["low", "medium", "high", "critical"]).optional(),
  taintGeneration: z.number().int().nonnegative().optional(),
  origin: z.string().optional(),
  status: z.enum([
    "pending",
    "running",
    "done",
    "error",
    "awaiting-confirmation"
  ]),
  callId: z.string().optional(),
  startedAt: z.number(),
  completedAt: z.number().optional(),
  sources: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).optional(),
        title: z.string(),
        url: optionalString,
        excerpt: optionalString,
        publishedAt: optionalString,
        source: optionalString,
        score: optionalNumber,
        category: optionalString,
        used: optionalBoolean
      })
    )
    .optional(),
  error: z.string().optional(),
  declined: optionalBoolean,
  executed: optionalBoolean,
  truncated: z.boolean().optional(),
  args: z.record(z.string(), z.unknown()).optional(),
  resultPreview: z.string().optional(),
  /** Show the model-provided approval summary as plain text. */
  confirmationSummary: z.string().max(2_000).optional(),
  /** Translation keys for notices the prompt must show before an approval. */
  confirmationNotes: z.array(z.string().max(120)).max(8).optional()
})

export const ActivityTextSchema = z.object({
  text: z.string(),
  textKey: z.string().optional()
})

/** Persistable progress event shown in a turn's reasoning trace. */
export const ActivityEventSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "preparing_context",
    "query_rewrite",
    "searching_memory",
    "searching_files",
    "reading_page",
    "calling_tool",
    "generating_answer"
  ]),
  label: z.string(),
  labelKey: z.string().optional(),
  status: z.enum(["running", "done", "error"]),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  inputPreview: z.string().optional(),
  outputPreview: z.union([z.string(), ActivityTextSchema]).optional(),
  resultCount: z.number().optional(),
  sourceTitles: z.array(z.union([z.string(), ActivityTextSchema])).optional(),
  error: z.string().optional()
})

/**
 * How many parts of a long page are summed up, of how many. `range` is the
 * stretch of the video being read, and `missed` numbers the parts the model
 * wrote nothing for.
 */
export const SummaryProgressSchema = z.object({
  done: z.number().int().nonnegative(),
  parts: z.number().int().positive(),
  range: z.string().optional(),
  missed: z.array(z.number().int().positive()).optional()
})

/** Provider-neutral model-requested tool call. */
export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  argumentsUnreadable: z.boolean().optional(),
  runId: z.string().optional()
})

/**
 * Context that exists only at send time but is required to resume a turn after
 * optional access is granted. Conversation messages and the user message stay
 * in their canonical rows and are deliberately not duplicated here.
 */
export const PermissionResumeSnapshotSchema = z.object({
  version: z.literal(1),
  turnId: z.string().min(1),
  model: z.string().min(1),
  providerId: z.string().min(1).optional(),
  createdAt: z.number().int().nonnegative(),
  context: z.object({
    files: z.array(ContextFileInputSchema).optional(),
    hasTabContext: z.boolean(),
    contextText: z.string(),
    tabDocuments: z.array(PageDocumentSchema),
    memoryEnabled: z.boolean(),
    maxTabContextChars: z.number(),
    maxRagContextChars: z.number(),
    groundedOnlyMode: z.boolean(),
    selectedModel: z.string(),
    selectedModelRef: z
      .object({
        providerId: z.string(),
        modelId: z.string()
      })
      .nullable(),
    customModel: z.string().optional()
  })
})

export type PermissionResumeSnapshot = z.infer<
  typeof PermissionResumeSnapshotSchema
>

/** App-owned recovery notice for a capability blocked by optional access. */
export const PermissionNoticeSchema = z.object({
  capabilityId: z.enum([
    "bookmarks",
    "history",
    "downloads",
    "tabGroups",
    "sessions",
    "reminders",
    /**
     * Legacy: requests saved while waiting for the retired browser agent. They
     * stay readable so the chat can still answer them without it.
     */
    "browserAgent"
  ]),
  focusId: z.string(),
  labelKey: z.string(),
  missingPermissions: z.array(
    z.enum([
      "bookmarks",
      "history",
      "notifications",
      "downloads",
      "tabGroups",
      "alarms",
      "sessions"
    ])
  ),
  // Optional so notices written by 0.13.0 remain readable. New notices always
  // include it; a legacy notice falls back to context-free regeneration.
  resume: PermissionResumeSnapshotSchema.optional(),
  /** Successful resume marker; resolved notices remain as tree anchors. */
  resolvedAt: z.number().int().nonnegative().optional()
})

/** Citations kept per message at most; a provider listing more is trimmed. */
export const MAX_WEB_CITATIONS = 16

/**
 * A page the provider's own web search consulted for this answer — an OpenAI
 * `url_citation` annotation, as OpenRouter's web plugin and the olc proxy send
 * them. Provider-reported data: never fetched, only shown as a link, which is
 * why the scheme is held to http(s) — a `javascript:` URL is a link too.
 */
export const WebCitationSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  title: z.string().max(512).optional()
})

export type WebCitation = z.infer<typeof WebCitationSchema>

/** ---- Metrics ---- */
/** Optional persisted generation, retrieval, and tool-execution measurements. */
export const ChatMessageMetricsSchema = z.object({
  total_duration: z.number().optional(),
  load_duration: z.number().optional(),
  prompt_eval_count: z.number().optional(),
  prompt_eval_duration: z.number().optional(),
  eval_count: z.number().optional(),
  eval_duration: z.number().optional(),
  prompt_cached_count: z.number().nonnegative().optional(),
  reasoning_count: z.number().nonnegative().optional(),
  cost_usd: z.number().nonnegative().optional(),
  ragQuery: z.string().optional(),
  ragSources: z.array(RagSourceSchema).optional(),
  usedContextChunks: z.array(UsedContextChunkSchema).optional(),
  activityEvents: z.array(ActivityEventSchema).optional(),
  toolRuns: z.array(ToolRunSchema).optional(),
  webCitations: z.array(WebCitationSchema).max(MAX_WEB_CITATIONS).optional(),
  groundedOnlyMode: z.boolean().optional(),
  insufficientContext: z.boolean().optional(),
  summaryProgress: SummaryProgressSchema.optional(),
  promptInputLength: z.number().optional(),
  promptAugmentedLength: z.number().optional(),
  tabContextLength: z.number().optional(),
  ragContextLength: z.number().optional(),
  tabContextTruncated: z.boolean().optional(),
  contextBuildFailed: z.boolean().optional(),
  thinkingOnlyResponse: z.boolean().optional(),
  emptyResponse: z.boolean().optional(),
  interrupted: z.boolean().optional(),
  truncated: z.boolean().optional(),
  permissionNotice: PermissionNoticeSchema.optional()
})
