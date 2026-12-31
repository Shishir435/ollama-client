import { z } from "zod"
import { ReasoningEffortSupportSchema } from "./provider-rpc"

const EmbeddingVectorSchema = z.array(z.number().finite()).min(1).max(100_000)

export const EmbeddingsIndexMessagesRequestSchema = z
  .object({
    messageIds: z.array(z.number().int().positive()).max(100).default([]),
    rebuild: z.boolean().default(false)
  })
  .strict()
export const EmbeddingsIndexMessagesResultSchema = z
  .object({ queued: z.literal(true) })
  .strict()
export type EmbeddingsIndexMessagesRequest = z.input<
  typeof EmbeddingsIndexMessagesRequestSchema
>
export type EmbeddingsIndexMessagesResult = z.infer<
  typeof EmbeddingsIndexMessagesResultSchema
>

export const EmbeddingsGenerateRequestSchema = z
  .object({
    text: z.string().max(2_000_000),
    model: z.string().min(1).max(500).optional()
  })
  .strict()

export const EmbeddingsGenerateResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      embedding: EmbeddingVectorSchema,
      model: z.string().min(1).max(500),
      providerId: z.string().min(1).max(200)
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string().max(2_000),
      code: z.string().max(100).optional()
    })
    .strict()
])

/**
 * Model lifecycle and catalog methods.
 *
 * These replace the last request/response `MESSAGE_KEYS` handlers. They are
 * split from `provider-rpc.ts` because they act on a *model* — the provider is
 * a routing hint, resolved server-side — while `providers.*` acts on stored
 * provider configuration.
 */

const ModelRefSchema = z
  .object({
    model: z.string().min(1).max(500),
    providerId: z.string().min(1).max(200).optional()
  })
  .strict()

const ModelDetailsSchema = z
  .object({
    details: z
      .object({
        parent_model: z.string().default(""),
        format: z.string().default(""),
        family: z.string().default(""),
        families: z.array(z.string()).max(100).default([]),
        parameter_size: z.string().default(""),
        quantization_level: z.string().default("")
      })
      .optional(),
    /**
     * Opaque Ollama `/api/show` metadata. Keys vary by model architecture, so
     * consumers must not assume a fixed shape.
     */
    model_info: z.record(z.string(), z.unknown()).optional(),
    capabilities: z.array(z.string().max(100)).max(50).optional(),
    capabilityHints: z
      .object({ reasoning: ReasoningEffortSupportSchema.optional() })
      .strict()
      .optional()
  })
  .strict()

/**
 * Estimate of the tool-definition tokens a turn adds to the request. The
 * per-chat connector choice is read by the worker from the stored session.
 */
export const ModelsEstimateToolTokensRequestSchema = z
  .object({
    modelId: z.string().min(1).max(500),
    providerId: z.string().min(1).max(200).optional(),
    sessionId: z.string().min(1).max(200).optional(),
    /** Staged files by index id; an empty id is a file not indexed yet. */
    files: z.array(z.string().max(200)).max(100).optional(),
    /** Grounded mode after the selected pages' site rules. */
    groundedOnlyMode: z.boolean().optional()
  })
  .strict()
export const ModelsEstimateToolTokensResultSchema = z
  .object({
    toolTokens: z.number().int().nonnegative(),
    /** Output allowance the provider will put on the wire, when it names one. */
    outputReserve: z.number().int().positive().optional(),
    /** Tools offered only when the draft asks for them, priced by name. */
    intentToolTokens: z
      .record(z.string().min(1).max(100), z.number().int().nonnegative())
      .optional()
  })
  .strict()
export type ModelsEstimateToolTokensRequest = z.input<
  typeof ModelsEstimateToolTokensRequestSchema
>
export type ModelsEstimateToolTokensResult = z.infer<
  typeof ModelsEstimateToolTokensResultSchema
>

export const ModelsGetDetailsRequestSchema = ModelRefSchema

/**
 * Provider-neutral model details returned across the extension RPC boundary.
 *
 * Detail fields are defaulted instead of optional because providers report
 * different subsets while model-card consumers render every field. Missing
 * strings become `""` and missing families become `[]`, so importers do not
 * need provider-specific `undefined` handling. `model_info` remains an opaque
 * map because Ollama keys vary by model architecture.
 */
export const ModelsGetDetailsResultSchema = z
  .object({
    /** The provider the worker actually resolved the model to. */
    providerId: z.string(),
    /** Whether that provider can self-report details at all. */
    supportsDetails: z.boolean(),
    details: ModelDetailsSchema.nullable()
  })
  .strict()

/**
 * One shape for every provider's "currently resident" answer. Ollama's
 * `/api/ps` and LM Studio's model list disagree on field names, and the caller
 * renders one card either way — so normalization belongs here, not in the UI.
 */
const LoadedModelSchema = z
  .object({
    name: z.string(),
    sizeBytes: z.number().nonnegative(),
    family: z.string(),
    parameterSize: z.string(),
    quantizationLevel: z.string()
  })
  .strict()

export const ModelsListLoadedRequestSchema = z
  .object({ providerId: z.string().min(1).max(200).optional() })
  .strict()
/**
 * Normalized resident-model list shared by providers with incompatible native
 * responses. Missing provider values are represented by empty strings or zero
 * before this schema is reached, keeping provider branching out of importers.
 */
export const ModelsListLoadedResultSchema = z
  .object({ models: z.array(LoadedModelSchema).max(200) })
  .strict()

export const ModelsUnloadRequestSchema = ModelRefSchema
export const ModelsUnloadResultSchema = z
  .object({ unloaded: z.boolean() })
  .strict()

export const ModelsDeleteRequestSchema = ModelRefSchema
export const ModelsDeleteResultSchema = z
  .object({ deleted: z.boolean() })
  .strict()

export const ModelsWarmupRequestSchema = z
  .object({
    model: z.string().min(1).max(500),
    providerId: z.string().min(1).max(200).optional(),
    previousModel: z.string().min(1).max(500).optional(),
    previousProviderId: z.string().min(1).max(200).optional(),
    /** `draft`: the user started typing, so a local model is loaded whatever its on-select setting says. */
    reason: z.enum(["select", "draft"]).optional()
  })
  .strict()
export const ModelsWarmupResultSchema = z
  .object({
    /** False when the model's config opts out or the cooldown has not elapsed. */
    warmed: z.boolean(),
    /** True when switching away unloaded the previous model. */
    unloadedPrevious: z.boolean()
  })
  .strict()

/**
 * Where a draft stands, so the worker can have a local model read the start of
 * its prompt early. The draft itself is never sent.
 */
export const ModelsPrimePromptRequestSchema = z
  .object({
    modelId: z.string().min(1).max(500),
    providerId: z.string().min(1).max(200).optional(),
    sessionId: z.string().min(1).max(200).optional(),
    /** Saved messages the panel shows, oldest first. */
    messageIds: z.array(z.number().int().positive()).max(1000),
    /** Grounded mode after the selected pages' site rules. */
    groundedOnlyMode: z.boolean(),
    /** Pages attached to the draft, only when short enough to be sent whole. */
    page: z
      .object({
        documents: z
          .array(
            z
              .object({
                id: z.string().max(200),
                title: z.string().max(2000),
                content: z.string().max(20_000)
              })
              .strict()
          )
          .max(20),
        text: z.string().max(60_000),
        maxTabContextChars: z.number(),
        maxRagContextChars: z.number()
      })
      .strict()
      .optional()
  })
  .strict()
export const ModelsPrimePromptResultSchema = z
  .object({ primed: z.boolean() })
  .strict()

/**
 * The library pages are fetched in the background and parsed by the caller:
 * `DOMParser` does not exist in an MV3 service worker. The HTML is remote,
 * untrusted, and only ever parsed into a name/description list — the cap keeps
 * a hostile or broken response from crossing the boundary unbounded.
 */
const LibraryHtmlSchema = z.string().max(4_000_000)

export const ModelsSearchLibraryRequestSchema = z
  .object({ query: z.string().min(1).max(200) })
  .strict()
/**
 * Bounded remote library HTML for parsing in an extension page. HTML crosses
 * the boundary because MV3 service workers have no `DOMParser`; callers must
 * treat it as untrusted and extract only the supported model metadata.
 */
export const ModelsSearchLibraryResultSchema = z
  .object({ html: LibraryHtmlSchema })
  .strict()

export const ModelsGetLibraryVariantsRequestSchema = z
  .object({ name: z.string().min(1).max(200) })
  .strict()
/** @see ModelsSearchLibraryResultSchema */
export const ModelsGetLibraryVariantsResultSchema = z
  .object({ html: LibraryHtmlSchema })
  .strict()

/**
 * What passages of the open page mean, to the user's own model for many
 * languages. Refused when there is none on this computer.
 */
export const EmbeddingsReadPageRequestSchema = z
  .object({ texts: z.array(z.string().max(20_000)).min(1).max(32) })
  .strict()

export const EmbeddingsReadPageResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      /** The model and the server it runs on. */
      route: z.string().min(1).max(5_000),
      embeddings: z.array(EmbeddingVectorSchema)
    })
    .strict(),
  z.object({ ok: z.literal(false) }).strict()
])

export type EmbeddingsReadPageRequest = z.input<
  typeof EmbeddingsReadPageRequestSchema
>
export type EmbeddingsReadPageResult = z.infer<
  typeof EmbeddingsReadPageResultSchema
>

export const EmbeddingsCheckModelRequestSchema = z
  .object({
    model: z.string().min(1).max(500).optional(),
    providerId: z.string().min(1).max(200).optional()
  })
  .strict()
export const EmbeddingsCheckModelResultSchema = z
  .object({
    exists: z.boolean(),
    status: z
      .enum(["available", "missing", "unavailable", "unverified"])
      .optional(),
    canDownload: z.boolean().optional(),
    /**
     * Resolution trace for the diagnostics log. Bounded and content-free — it
     * carries provider ids and endpoint classes, never prompts or credentials.
     */
    debug: z.record(z.string(), z.unknown()).optional()
  })
  .strict()

export const EmbeddingsPrepareModelRequestSchema = z
  .object({
    model: z.string().min(1).max(500).optional(),
    providerId: z.string().min(1).max(200).optional()
  })
  .strict()
export const EmbeddingsPrepareModelResultSchema = z
  .object({
    ready: z.boolean(),
    prepared: z.boolean(),
    error: z.string().max(2000).optional()
  })
  .strict()

export type ModelsGetDetailsRequest = z.input<
  typeof ModelsGetDetailsRequestSchema
>
/**
 * Provider-neutral details with display fields normalized to empty values.
 * @see ModelsGetDetailsResultSchema
 */
export type ModelsGetDetailsResult = z.infer<
  typeof ModelsGetDetailsResultSchema
>
export type ModelsListLoadedRequest = z.input<
  typeof ModelsListLoadedRequestSchema
>
/** Provider-neutral resident-model collection. */
export type ModelsListLoadedResult = z.infer<
  typeof ModelsListLoadedResultSchema
>
/**
 * One provider-neutral resident-model row; unavailable values use `""` or `0`.
 * @see ModelsListLoadedResultSchema
 */
export type LoadedModel = z.infer<typeof LoadedModelSchema>
export type ModelsUnloadRequest = z.input<typeof ModelsUnloadRequestSchema>
export type ModelsUnloadResult = z.infer<typeof ModelsUnloadResultSchema>
export type ModelsDeleteRequest = z.input<typeof ModelsDeleteRequestSchema>
export type ModelsDeleteResult = z.infer<typeof ModelsDeleteResultSchema>
export type ModelsWarmupRequest = z.input<typeof ModelsWarmupRequestSchema>
export type ModelsWarmupResult = z.infer<typeof ModelsWarmupResultSchema>
export type ModelsPrimePromptRequest = z.input<
  typeof ModelsPrimePromptRequestSchema
>
export type ModelsPrimePromptResult = z.infer<
  typeof ModelsPrimePromptResultSchema
>
export type ModelsSearchLibraryRequest = z.input<
  typeof ModelsSearchLibraryRequestSchema
>
/** Bounded, untrusted HTML intended for extension-page parsing. */
export type ModelsSearchLibraryResult = z.infer<
  typeof ModelsSearchLibraryResultSchema
>
export type ModelsGetLibraryVariantsRequest = z.input<
  typeof ModelsGetLibraryVariantsRequestSchema
>
/** Bounded, untrusted HTML intended for extension-page parsing. */
export type ModelsGetLibraryVariantsResult = z.infer<
  typeof ModelsGetLibraryVariantsResultSchema
>
export type EmbeddingsCheckModelRequest = z.input<
  typeof EmbeddingsCheckModelRequestSchema
>
export type EmbeddingsCheckModelResult = z.infer<
  typeof EmbeddingsCheckModelResultSchema
>
export type EmbeddingsPrepareModelRequest = z.input<
  typeof EmbeddingsPrepareModelRequestSchema
>
export type EmbeddingsPrepareModelResult = z.infer<
  typeof EmbeddingsPrepareModelResultSchema
>
export type EmbeddingsGenerateRequest = z.input<
  typeof EmbeddingsGenerateRequestSchema
>
export type EmbeddingsGenerateResult = z.infer<
  typeof EmbeddingsGenerateResultSchema
>

/** How many copies of a bundled model the user allows. Absent means automatic. */
const bundledWorkersSchema = z.union([z.literal(2), z.literal(3), z.literal(4)])

/** Local inference is separately routed to the existing worker host. */
export const EmbeddingsNativeGenerateRequestSchema = z
  .object({
    text: z.string().max(200000),
    /** Indexing work, which waits while a question needs the model. */
    background: z.boolean().optional(),
    workers: bundledWorkersSchema.optional()
  })
  .strict()
export const EmbeddingsNativeGenerateResultSchema = z
  .object({ embedding: z.array(z.number().finite()).length(384) })
  .strict()
export const EmbeddingsNativeRankRequestSchema = z
  .object({
    query: z.string().max(200000),
    /** Most promising first: a slow computer only gets to the first ones. */
    passages: z.array(z.string().max(200000)).min(1).max(32),
    budgetMs: z.number().int().positive().max(10000),
    workers: bundledWorkersSchema.optional()
  })
  .strict()
export const EmbeddingsNativeRankResultSchema = z
  .object({
    /** One for each of the first passages; fewer when time ran out. */
    scores: z.array(z.number().finite()).max(32)
  })
  .strict()
export const EmbeddingsNativeStatusRequestSchema = z.object({}).strict()
export const EmbeddingsNativeStatusResultSchema = z
  .object({
    mode: z.enum(["external", "bundled"]),
    dismissed: z.boolean(),
    migration: z.enum(["idle", "building", "changed"]),
    current: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
  .strict()
export const EmbeddingsNativeCommandRequestSchema = z.discriminatedUnion(
  "action",
  [
    z
      .object({
        action: z.enum([
          "start",
          "resume",
          "cancel",
          "keep",
          "dismiss",
          "external"
        ])
      })
      .strict()
  ]
)
export const EmbeddingsNativeCommandResultSchema =
  EmbeddingsNativeStatusResultSchema
