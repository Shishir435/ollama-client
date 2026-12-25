import {
  type ContextFileInput,
  DurableContextOptionsSchema,
  type PageDocument
} from "@ollama-client/contracts/context"
import type { ChatMessage, SelectedModelRef } from "@/types"
import { toRuntimeChatMessage } from "@/types/chat.schemas"

/** A page would have to be searched where only a whole one was allowed. */
export class PageSearchNeededError extends Error {
  override name = "PageSearchNeededError"
}

/** Runtime-normalized context command used inside the application. */
export interface DurableContextOptions {
  replayOfUserMessageId?: number
  editedFromMessageId?: number
  rawInput: string
  files?: ContextFileInput[]
  messages: ChatMessage[]
  hasTabContext: boolean
  contextText: string
  tabDocuments: PageDocument[]
  memoryEnabled: boolean
  maxTabContextChars: number
  maxRagContextChars: number
  groundedOnlyMode: boolean
  retrievalToolsActive?: boolean
  selectedModel: string
  selectedModelRef: SelectedModelRef | null
  customModel?: string
  browserTabId?: number
}

export const parseDurableContextOptions = (
  value: unknown
): DurableContextOptions => {
  const parsed = DurableContextOptionsSchema.parse(value)
  return {
    ...parsed,
    messages: parsed.messages.map(toRuntimeChatMessage)
  }
}
