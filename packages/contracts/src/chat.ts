/**
 * Public surface for persisted chat data.
 *
 * A barrel rather than a module: the concepts split into `chat-activity`,
 * `chat-attachments`, `chat-replay` and `chat-message`, but this path is the
 * one every consumer and the package's `./chat` export already name. Importing
 * a part directly is fine inside the package; outside it, come through here.
 */

export {
  ActivityEventSchema,
  ActivityTextSchema,
  ChatMessageMetricsSchema,
  MAX_WEB_CITATIONS,
  PermissionNoticeSchema,
  type PermissionResumeSnapshot,
  PermissionResumeSnapshotSchema,
  RagSourceSchema,
  SummaryProgressSchema,
  ToolCallSchema,
  ToolRunSchema,
  UsedContextChunkSchema,
  type WebCitation,
  WebCitationSchema
} from "./chat-activity"
export {
  type FileAttachmentParsed,
  FileAttachmentSchema,
  ImageAttachmentSchema
} from "./chat-attachments"
export {
  ChatMessageErrorSchema,
  type ChatMessageParsed,
  ChatMessageSchema,
  type ChatSessionImportParsed,
  ChatSessionImportSchema,
  type ChatSessionParsed,
  ChatSessionSchema
} from "./chat-message"
export { ProviderReplayArtifactSchema } from "./chat-replay"
