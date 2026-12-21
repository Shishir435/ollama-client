import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { useWorkspace } from "@/features/workspaces/store"
import { useSetting } from "@/hooks/use-setting"
import { ensureKeywordIndexBuilt } from "@/lib/embeddings/auto-index"
import type { SearchResult } from "@/lib/embeddings/vector-store"
import { searchHybrid } from "@/lib/embeddings/vector-store"
import { getDisplayErrorMessage } from "@/lib/error-display"
import { createAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { SETTINGS } from "@/lib/storage/settings"
import { generateEmbedding } from "@/protocol/embedding-client"

export interface ChatSearchResult {
  result: SearchResult
  sessionId: string
  messageContent: string
  role: "user" | "assistant"
  timestamp: number
  messageId?: number
}

export interface UseSemanticChatSearchOptions {
  limit?: number
  minSimilarity?: number
  sessionId?: string // Filter by specific session
}

export const useSemanticChatSearch = () => {
  const [isSearching, setIsSearching] = useState(false)
  const workspace = useWorkspace()
  const [error, setError] = useState<string | null>(null)
  const { t } = useTranslation()
  const [embeddingConfig] = useSetting(SETTINGS.EMBEDDING_CONFIG)

  const search = useCallback(
    async (
      query: string,
      options: UseSemanticChatSearchOptions = {}
    ): Promise<ChatSearchResult[]> => {
      if (workspace || !query.trim()) {
        return []
      }

      setIsSearching(true)
      setError(null)

      try {
        // Generate embedding for query
        const embeddingResult = await generateEmbedding(query.trim())

        if ("error" in embeddingResult) {
          throw createAppError(embeddingResult.error, { kind: "provider" })
        }

        // Get search options from config or provided options
        const config = embeddingConfig
        const searchOptions = {
          limit: options.limit ?? config?.defaultSearchLimit ?? 10,
          minSimilarity:
            options.minSimilarity ?? config?.defaultMinSimilarity ?? 0.7,
          type: "chat" as const,
          sessionId: options.sessionId,
          embeddingModel: embeddingResult.model,
          embeddingProviderId: embeddingResult.providerId,
          embeddingDimension: embeddingResult.embedding.length
        }

        // Auto-build keyword index on first use (backward compatibility)
        try {
          await ensureKeywordIndexBuilt()
        } catch (indexError) {
          logger.warn(
            "Keyword Index auto-build failed, continuing without keyword search",
            "useSemanticChatSearch",
            { error: indexError }
          )
          // Continue with semantic-only search
        }

        // Use hybrid search (keyword + semantic) for better exact matching
        const results = await searchHybrid(
          query.trim(), // Raw text for keyword search
          embeddingResult.embedding, // Embedding for semantic search
          searchOptions
        )

        // Transform results to include session info
        const chatResults: ChatSearchResult[] = results.map((result) => ({
          result,
          sessionId: result.document.metadata.sessionId || "",
          messageContent: result.document.content,
          role:
            result.document.metadata.role === "assistant"
              ? "assistant"
              : "user",
          timestamp: result.document.metadata.timestamp,
          messageId: result.document.metadata.messageId
        }))

        return chatResults
      } catch (err) {
        const errorMessage = getDisplayErrorMessage(
          err,
          t("chat.search.failed")
        )
        setError(errorMessage)
        logger.error("Semantic search error", "useSemanticChatSearch", {
          error: err
        })
        return []
      } finally {
        setIsSearching(false)
      }
    },
    [embeddingConfig, t, workspace]
  )

  return {
    search,
    isSearching,
    error
  }
}
