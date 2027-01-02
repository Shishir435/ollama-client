import {
  ConnectorResultSchema,
  ConnectorsListRequestSchema,
  ConnectorsListResultSchema,
  ConnectorsRefreshRequestSchema,
  ConnectorsRemoveRequestSchema,
  ConnectorsRemoveResultSchema,
  ConnectorsSaveRequestSchema,
  ConnectorsSetEnabledRequestSchema,
  ConnectorsSetToolRequestSchema,
  ConnectorsSyncBridgeRequestSchema,
  ConnectorsSyncBridgeResultSchema
} from "@ollama-client/contracts/connector-rpc"
import {
  ModelPullCancelRequestSchema,
  ModelPullCancelResultSchema,
  ModelPullGetRequestSchema,
  ModelPullGetResultSchema,
  ModelPullListActiveRequestSchema,
  ModelPullListActiveResultSchema,
  ModelPullSubmitRequestSchema,
  ModelPullSubmitResultSchema
} from "@ollama-client/contracts/model-pull-rpc"
import {
  EmbeddingsCheckModelRequestSchema,
  EmbeddingsIndexMessagesRequestSchema,
  EmbeddingsIndexMessagesResultSchema,
  EmbeddingsCheckModelResultSchema,
  EmbeddingsGenerateRequestSchema,
  EmbeddingsGenerateResultSchema,
  EmbeddingsNativeCommandRequestSchema,
  EmbeddingsNativeCommandResultSchema,
  EmbeddingsNativeGenerateRequestSchema,
  EmbeddingsNativeGenerateResultSchema,
  EmbeddingsNativeRankRequestSchema,
  EmbeddingsNativeRankResultSchema,
  EmbeddingsNativeStatusRequestSchema,
  EmbeddingsNativeStatusResultSchema,
  EmbeddingsPrepareModelRequestSchema,
  EmbeddingsPrepareModelResultSchema,
  EmbeddingsReadPageRequestSchema,
  EmbeddingsReadPageResultSchema,
  ModelsEstimateToolTokensRequestSchema,
  ModelsEstimateToolTokensResultSchema,
  ModelsGetDetailsRequestSchema,
  ModelsGetDetailsResultSchema,
  ModelsGetLibraryVariantsRequestSchema,
  ModelsGetLibraryVariantsResultSchema,
  ModelsListLoadedRequestSchema,
  ModelsListLoadedResultSchema,
  ModelsSearchLibraryRequestSchema,
  ModelsSearchLibraryResultSchema,
  ModelsDeleteRequestSchema,
  ModelsDeleteResultSchema,
  ModelsUnloadRequestSchema,
  ModelsUnloadResultSchema,
  ModelsPrimePromptRequestSchema,
  ModelsPrimePromptResultSchema,
  ModelsWarmupRequestSchema,
  ModelsWarmupResultSchema
} from "@ollama-client/contracts/model-rpc"
import {
  BrowserModelStatusRequestSchema,
  BrowserModelStatusResultSchema
} from "@ollama-client/contracts/provider-rpc"
import {
  ProvidersIconsRequestSchema,
  ProvidersIconsResultSchema,
  ProvidersListModelsRequestSchema,
  ProvidersListModelsResultSchema,
  ProvidersListRequestSchema,
  ProvidersListResultSchema,
  ProvidersProbeModelCapabilitiesRequestSchema,
  ProvidersProbeModelCapabilitiesResultSchema,
  ProvidersRemoveRequestSchema,
  ProvidersRemoveResultSchema,
  ProvidersSetEnabledRequestSchema,
  ProvidersSetEnabledResultSchema,
  ProvidersToggleCloudModelsRequestSchema,
  ProvidersToggleCloudModelsResultSchema,
  ProvidersUpsertRequestSchema,
  ProvidersUpsertResultSchema,
  ProviderTestConnectionRequestSchema,
  ProviderTestConnectionResultSchema
} from "@ollama-client/contracts/provider-rpc"
import { RpcMethod, type RpcSource } from "@ollama-client/contracts/rpc"
import {
  SessionsDeleteMessageRequestSchema,
  SessionsDeleteMessageResultSchema,
  SessionsDeleteRequestSchema,
  SessionsDeleteResultSchema
} from "@ollama-client/contracts/session-rpc"
import type { z } from "zod"
export interface RpcMethodDefinition {
  request: z.ZodType
  response: z.ZodType
  allowedSources: readonly RpcSource[]
  timeoutMs?: number
  operation: "query" | "command"
}

const extensionPagesOnly = ["extension-page"] as const

/**
 * Runtime policy paired with every typed RPC contract. Timeouts reflect the
 * operation rather than a global default: model warmup and embedding prepare
 * may perform cold-start or pull work, while ordinary queries stay bounded.
 */
export const RPC_METHOD_DEFINITIONS: Record<RpcMethod, RpcMethodDefinition> = {
  [RpcMethod.EmbeddingsIndexMessages]: {
    request: EmbeddingsIndexMessagesRequestSchema,
    response: EmbeddingsIndexMessagesResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "command"
  },
  [RpcMethod.BrowserModelStatus]: {
    request: BrowserModelStatusRequestSchema,
    response: BrowserModelStatusResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 40000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsNativeGenerate]: {
    request: EmbeddingsNativeGenerateRequestSchema,
    response: EmbeddingsNativeGenerateResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 65000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsNativeRank]: {
    request: EmbeddingsNativeRankRequestSchema,
    response: EmbeddingsNativeRankResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsNativeStatus]: {
    request: EmbeddingsNativeStatusRequestSchema,
    response: EmbeddingsNativeStatusResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 65000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsNativeCommand]: {
    request: EmbeddingsNativeCommandRequestSchema,
    response: EmbeddingsNativeCommandResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 125000,
    operation: "command"
  },

  [RpcMethod.ProvidersList]: {
    request: ProvidersListRequestSchema,
    response: ProvidersListResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 5_000,
    operation: "query"
  },
  [RpcMethod.ProvidersTestConnection]: {
    request: ProviderTestConnectionRequestSchema,
    response: ProviderTestConnectionResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "command"
  },
  [RpcMethod.ProvidersListModels]: {
    request: ProvidersListModelsRequestSchema,
    response: ProvidersListModelsResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "query"
  },
  [RpcMethod.ProvidersToggleCloudModels]: {
    request: ProvidersToggleCloudModelsRequestSchema,
    response: ProvidersToggleCloudModelsResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "command"
  },
  [RpcMethod.ProvidersUpsert]: {
    request: ProvidersUpsertRequestSchema,
    response: ProvidersUpsertResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ProvidersSetEnabled]: {
    request: ProvidersSetEnabledRequestSchema,
    response: ProvidersSetEnabledResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ProvidersRemove]: {
    request: ProvidersRemoveRequestSchema,
    response: ProvidersRemoveResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ProvidersProbeModelCapabilities]: {
    request: ProvidersProbeModelCapabilitiesRequestSchema,
    response: ProvidersProbeModelCapabilitiesResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 35_000,
    operation: "command"
  },
  /*
   * A command despite reading like a getter: it fetches icons the device has
   * not seen, writes them to the device-local cache, and empties that cache
   * when the user has turned the lookup off. Queries promise none of that, and
   * the label is the only thing that tells the next reader which promise holds.
   */
  [RpcMethod.ProvidersIcons]: {
    request: ProvidersIconsRequestSchema,
    response: ProvidersIconsResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "command"
  },
  [RpcMethod.ModelsGetDetails]: {
    request: ModelsGetDetailsRequestSchema,
    response: ModelsGetDetailsResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "query"
  },
  [RpcMethod.ModelsEstimateToolTokens]: {
    request: ModelsEstimateToolTokensRequestSchema,
    response: ModelsEstimateToolTokensResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "query"
  },
  [RpcMethod.ModelsListLoaded]: {
    request: ModelsListLoadedRequestSchema,
    response: ModelsListLoadedResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "query"
  },
  [RpcMethod.ModelsUnload]: {
    request: ModelsUnloadRequestSchema,
    response: ModelsUnloadResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "command"
  },
  [RpcMethod.ModelsDelete]: {
    request: ModelsDeleteRequestSchema,
    response: ModelsDeleteResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 60_000,
    operation: "command"
  },
  [RpcMethod.ModelsWarmup]: {
    request: ModelsWarmupRequestSchema,
    response: ModelsWarmupResultSchema,
    allowedSources: extensionPagesOnly,
    /**
     * A cold model can take a while to become resident; this is the same wait
     * the user would see on their first message.
     */
    timeoutMs: 120_000,
    operation: "command"
  },
  [RpcMethod.ModelsPrimePrompt]: {
    request: ModelsPrimePromptRequestSchema,
    response: ModelsPrimePromptResultSchema,
    allowedSources: extensionPagesOnly,
    /** Includes loading the model, and reading a long chat on a slow computer. */
    timeoutMs: 300_000,
    operation: "command"
  },
  [RpcMethod.ModelsSearchLibrary]: {
    request: ModelsSearchLibraryRequestSchema,
    response: ModelsSearchLibraryResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 20_000,
    operation: "query"
  },
  [RpcMethod.ModelsGetLibraryVariants]: {
    request: ModelsGetLibraryVariantsRequestSchema,
    response: ModelsGetLibraryVariantsResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 20_000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsCheckModel]: {
    request: EmbeddingsCheckModelRequestSchema,
    response: EmbeddingsCheckModelResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsPrepareModel]: {
    request: EmbeddingsPrepareModelRequestSchema,
    response: EmbeddingsPrepareModelResultSchema,
    allowedSources: extensionPagesOnly,
    // Preparing can mean pulling the model.
    timeoutMs: 300_000,
    operation: "command"
  },
  [RpcMethod.EmbeddingsGenerate]: {
    request: EmbeddingsGenerateRequestSchema,
    response: EmbeddingsGenerateResultSchema,
    allowedSources: extensionPagesOnly,
    /**
     * Embedding generation may include a cold start or a large migration
     * chunk. Keep a generous bound so a provider that accepts but never
     * completes still releases both page and background resources.
     */
    timeoutMs: 900_000,
    operation: "query"
  },
  [RpcMethod.EmbeddingsReadPage]: {
    request: EmbeddingsReadPageRequestSchema,
    response: EmbeddingsReadPageResultSchema,
    allowedSources: extensionPagesOnly,
    /** The first passages may wait for the model to load. */
    timeoutMs: 120_000,
    operation: "query"
  },
  [RpcMethod.IngestionSubmit]: {
    request: IngestionSubmitRequestSchema,
    response: IngestionSubmitResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "command"
  },
  [RpcMethod.IngestionGet]: {
    request: IngestionGetRequestSchema,
    response: IngestionGetResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 5_000,
    operation: "query"
  },
  [RpcMethod.IngestionCancel]: {
    request: IngestionCancelRequestSchema,
    response: IngestionCancelResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.IngestionAck]: {
    request: IngestionAckRequestSchema,
    response: IngestionAckResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 5_000,
    operation: "command"
  },
  [RpcMethod.ModelPullSubmit]: {
    request: ModelPullSubmitRequestSchema,
    response: ModelPullSubmitResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 15_000,
    operation: "command"
  },
  [RpcMethod.ModelPullGet]: {
    request: ModelPullGetRequestSchema,
    response: ModelPullGetResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 5_000,
    operation: "query"
  },
  [RpcMethod.ModelPullCancel]: {
    request: ModelPullCancelRequestSchema,
    response: ModelPullCancelResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ModelPullListActive]: {
    request: ModelPullListActiveRequestSchema,
    response: ModelPullListActiveResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 5_000,
    operation: "query"
  },
  [RpcMethod.DiagnosticsRun]: {
    request: DiagnosticsRunRequestSchema,
    response: DiagnosticsRunResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "command"
  },
  [RpcMethod.DiagnosticsGetBundle]: {
    request: DiagnosticsGetBundleRequestSchema,
    response: DiagnosticsGetBundleResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 30_000,
    operation: "query"
  },
  [RpcMethod.DiagnosticsClear]: {
    request: DiagnosticsClearRequestSchema,
    response: DiagnosticsClearResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 5_000,
    operation: "command"
  },
  /**
   * The whole delete of a conversation, owned by the background so a panel
   * closed mid-delete cannot leave it half-done.
   */
  [RpcMethod.SessionsDelete]: {
    request: SessionsDeleteRequestSchema,
    response: SessionsDeleteResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 60_000,
    operation: "command"
  },
  [RpcMethod.SessionsDeleteMessage]: {
    request: SessionsDeleteMessageRequestSchema,
    response: SessionsDeleteMessageResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 60_000,
    operation: "command"
  },
  [RpcMethod.ConnectorsList]: {
    request: ConnectorsListRequestSchema,
    response: ConnectorsListResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "query"
  },
  [RpcMethod.ConnectorsSave]: {
    request: ConnectorsSaveRequestSchema,
    response: ConnectorResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ConnectorsRemove]: {
    request: ConnectorsRemoveRequestSchema,
    response: ConnectorsRemoveResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ConnectorsRefresh]: {
    request: ConnectorsRefreshRequestSchema,
    response: ConnectorResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 45_000,
    operation: "command"
  },
  [RpcMethod.ConnectorsSetTool]: {
    request: ConnectorsSetToolRequestSchema,
    response: ConnectorResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ConnectorsSetEnabled]: {
    request: ConnectorsSetEnabledRequestSchema,
    response: ConnectorResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 10_000,
    operation: "command"
  },
  [RpcMethod.ConnectorsSyncBridge]: {
    request: ConnectorsSyncBridgeRequestSchema,
    response: ConnectorsSyncBridgeResultSchema,
    allowedSources: extensionPagesOnly,
    timeoutMs: 20_000,
    operation: "command"
  }
}

import {
  DiagnosticsClearRequestSchema,
  DiagnosticsClearResultSchema,
  DiagnosticsGetBundleRequestSchema,
  DiagnosticsGetBundleResultSchema,
  DiagnosticsRunRequestSchema,
  DiagnosticsRunResultSchema
} from "@ollama-client/contracts/diagnostics-rpc"
import {
  IngestionAckRequestSchema,
  IngestionAckResultSchema,
  IngestionCancelRequestSchema,
  IngestionCancelResultSchema,
  IngestionGetRequestSchema,
  IngestionGetResultSchema,
  IngestionSubmitRequestSchema,
  IngestionSubmitResultSchema
} from "@ollama-client/contracts/ingestion-rpc"
