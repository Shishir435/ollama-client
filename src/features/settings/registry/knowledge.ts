import { STORAGE_KEYS } from "@/lib/constants"
import type { SettingsEntryDefinition } from "./types"

export const CONVERSATION_CONTEXT = [
  {
    id: "memory-enabled",
    sectionId: "conversation-context",
    labelKey: "settings.memory.enable.label",
    descriptionKey: "settings.memory.enable.description",
    storageKey: STORAGE_KEYS.MEMORY.ENABLED,
    keywords: ["memory", "remember", "recall"]
  },
  {
    id: "clear-memory",
    sectionId: "conversation-context",
    labelKey: "settings.memory.clear.label",
    descriptionKey: "settings.memory.clear.description",
    destructive: true,
    keywords: ["clear", "forget", "memory"]
  },
  {
    id: "backfill-embeddings",
    sectionId: "conversation-context",
    labelKey: "chat.backfill.title",
    descriptionKey: "chat.backfill.description",
    advanced: true,
    keywords: ["backfill", "history", "embed", "index"]
  },
  {
    id: "max-tab-context-chars",
    sectionId: "prompt-budget",
    labelKey: "settings.prompt_context_limits.max_tab_context_chars",
    advanced: true,
    keywords: ["tab context", "characters", "limit", "budget"]
  }
] satisfies SettingsEntryDefinition[]

export const CONTEXT_LIMITS = [
  {
    id: "max-rag-context-chars",
    sectionId: "prompt-budget",
    labelKey: "settings.prompt_context_limits.max_rag_context_chars",
    advanced: true,
    keywords: ["rag context", "characters", "limit", "budget"]
  },
  {
    id: "max-tool-result-chars",
    sectionId: "prompt-budget",
    labelKey: "settings.prompt_context_limits.max_tool_result_chars",
    descriptionKey: "settings.prompt_context_limits.max_tool_result_chars_hint",
    advanced: true,
    keywords: ["tool result", "characters", "limit", "budget"]
  },
  {
    id: "auto-refresh-tab-context",
    sectionId: "prompt-budget",
    labelKey: "settings.prompt_context_limits.auto_refresh_label",
    descriptionKey: "settings.prompt_context_limits.auto_refresh_description",
    advanced: true,
    keywords: ["auto refresh", "tab context"]
  }
] satisfies SettingsEntryDefinition[]

export const CONNECTORS = [
  {
    id: "connectors",
    sectionId: "connectors",
    labelKey: "settings.connectors.title",
    descriptionKey: "settings.connectors.description",
    storageKey: STORAGE_KEYS.CONNECTORS.LIST,
    searchKeys: [
      "settings.experimental_badge",
      "settings.connectors.catalog.description",
      "settings.connectors.import.label"
    ],
    keywords: [
      "connectors",
      "mcp",
      "tools",
      "server",
      "integration",
      "experimental"
    ],
    aliases: [
      "model context protocol",
      "mcp server",
      "olc mcp",
      "plugins",
      "external tools"
    ]
  }
] satisfies SettingsEntryDefinition[]

export const WEB_SEARCH = [
  {
    id: "web-search-enabled",
    sectionId: "web-search",
    labelKey: "settings.web_search.enable.label",
    descriptionKey: "settings.web_search.enable.description",
    keywords: ["web search", "internet", "online", "search"]
  },
  {
    id: "web-search-provider",
    sectionId: "web-search",
    labelKey: "settings.web_search.provider.label",
    descriptionKey: "settings.web_search.provider.description",
    keywords: [
      "web search",
      "provider",
      "searxng",
      "brave",
      "tavily",
      "ollama",
      "keenable"
    ]
  },
  {
    id: "web-search-safe-search",
    sectionId: "web-search",
    advanced: true,
    labelKey: "settings.web_search.safe_search.label",
    descriptionKey: "settings.web_search.safe_search.description",
    keywords: ["safe search", "filter"]
  },
  {
    id: "web-search-endpoint",
    sectionId: "web-search",
    labelKey: "settings.web_search.endpoint.label",
    descriptionKey: "settings.web_search.endpoint.description",
    keywords: ["endpoint", "url", "searxng"]
  },
  {
    id: "web-search-api-key",
    sectionId: "web-search",
    labelKey: "settings.web_search.api_key.label",
    searchKeys: ["settings.web_search.ollama_description"],
    descriptionKey: "settings.web_search.api_key.description",
    keywords: ["api key", "token", "brave", "tavily", "ollama", "keenable"]
  },
  {
    id: "web-search-read-pages",
    sectionId: "web-search",
    labelKey: "settings.web_search.read_pages.label",
    descriptionKey: "settings.web_search.read_pages.description",
    keywords: ["read pages", "open results", "sources"]
  },
  {
    id: "web-search-result-count",
    sectionId: "web-search",
    advanced: true,
    labelKey: "settings.web_search.result_count.label",
    descriptionKey: "settings.web_search.result_count.description",
    keywords: ["result count", "results"]
  }
] satisfies SettingsEntryDefinition[]

export const KNOWLEDGE_SETTINGS = [
  {
    id: "rag-enabled",
    sectionId: "retrieval",
    labelKey: "model.embedding_config.rag_enable_label",
    descriptionKey: "model.embedding_config.rag_enable_description",
    keywords: ["rag", "retrieval", "knowledge"],
    aliases: [
      "RAG",
      "retrieval augmented generation",
      "embeddings",
      "document search",
      "search my documents",
      "knowledge base"
    ]
  },
  {
    id: "use-reranking",
    sectionId: "retrieval",
    labelKey: "model.embedding_config.reranking_label",
    descriptionKey: "model.embedding_config.reranking_description",
    advanced: true,
    keywords: ["rerank", "reranking", "retrieval"],
    aliases: ["cosine similarity", "reranker", "rerank"]
  },
  {
    id: "search-limit-topk",
    sectionId: "retrieval",
    labelKey: "model.embedding_config.search_limit_label",
    descriptionKey: "model.embedding_config.search_limit_description",
    advanced: true,
    keywords: ["search limit", "top k", "retrieval"],
    aliases: ["top-K", "top k results", "retrieval limit", "chunks returned"]
  },
  {
    id: "min-rerank-score",
    sectionId: "retrieval",
    labelKey: "knowledge_sets.min_rerank_label",
    descriptionKey: "knowledge_sets.min_rerank_description",
    advanced: true,
    keywords: ["min rerank", "score", "threshold", "retrieval"]
  },
  {
    id: "document-library",
    sectionId: "documents",
    labelKey: "smart.library",
    searchKeys: ["smart.reindex", "smart.search", "smart.addFile"],
    aliases: ["documents", "files", "indexing"]
  },
  {
    id: "active-knowledge-set",
    sectionId: "retrieval",
    labelKey: "knowledge_sets.active_label",
    descriptionKey: "knowledge_sets.active_description",
    advanced: true,
    keywords: ["knowledge set", "active", "collection"]
  },
  {
    id: "max-file-size-mb",
    sectionId: "files",
    advanced: true,
    labelKey: "file_upload.settings.max_file_size_label",
    descriptionKey: "file_upload.settings.max_file_size_description",
    keywords: ["file size", "upload", "limit"]
  },
  {
    id: "auto-embed-files",
    sectionId: "files",
    advanced: true,
    labelKey: "file_upload.settings.auto_embed_label",
    descriptionKey: "file_upload.settings.auto_embed_description",
    keywords: ["embed", "index", "attached files"],
    aliases: ["auto-embed", "file embedding", "privacy"]
  },
  {
    id: "max-image-size-mb",
    sectionId: "files",
    advanced: true,
    labelKey: "file_upload.settings.max_image_size_label",
    descriptionKey: "file_upload.settings.max_image_size_description",
    keywords: ["image size", "vision", "upload", "limit"]
  },
  {
    id: "chunk-size",
    sectionId: "chunking",
    labelKey: "model.embedding_config.chunk_size_label",
    descriptionKey: "model.embedding_config.chunk_size_description",
    advanced: true,
    keywords: ["chunk size", "splitting"],
    aliases: ["chunk", "chunks", "chunk size", "tokens per chunk"]
  },
  {
    id: "chunk-overlap",
    sectionId: "chunking",
    labelKey: "model.embedding_config.chunk_overlap_label",
    descriptionKey: "model.embedding_config.chunk_overlap_description",
    advanced: true,
    keywords: ["chunk overlap", "splitting"],
    aliases: ["chunk overlap", "overlapping chunks"]
  },
  {
    id: "chunking-strategy",
    sectionId: "chunking",
    labelKey: "model.embedding_config.chunking_strategy_label",
    advanced: true,
    keywords: ["chunking strategy", "splitting"],
    aliases: ["chunking", "semantic", "hybrid", "fixed size"]
  },
  {
    id: "max-embeddings-per-file",
    sectionId: "embedding-limits",
    labelKey: "model.embedding_config.max_embeddings_label",
    descriptionKey: "model.embedding_config.max_embeddings_description",
    advanced: true,
    keywords: ["embeddings", "limit", "per file"],
    aliases: ["embeddings per file", "chunks per file", "vectors"]
  },
  {
    id: "max-storage-size",
    sectionId: "embedding-limits",
    labelKey: "model.embedding_config.max_storage_label",
    descriptionKey: "model.embedding_config.max_storage_description",
    advanced: true,
    keywords: ["storage", "limit", "size"]
  },
  {
    id: "auto-cleanup",
    sectionId: "embedding-limits",
    labelKey: "model.embedding_config.auto_cleanup_label",
    descriptionKey: "model.embedding_config.auto_cleanup_description",
    advanced: true,
    keywords: ["cleanup", "auto", "prune"],
    aliases: ["delete embeddings", "prune embeddings"]
  },
  {
    id: "cleanup-days-old",
    sectionId: "embedding-limits",
    labelKey: "model.embedding_config.cleanup_age_label",
    descriptionKey: "model.embedding_config.cleanup_age_description",
    advanced: true,
    keywords: ["cleanup", "age", "days", "prune"]
  },
  {
    id: "remove-duplicate-vectors",
    sectionId: "vector-db",
    labelKey: "model.embedding_config.remove_duplicates_button",
    descriptionKey: "model.embedding_config.remove_duplicates_description",
    destructive: true,
    keywords: ["duplicates", "dedup", "vectors", "clean"]
  },
  {
    id: "clear-chat-vectors",
    sectionId: "vector-db",
    labelKey: "model.embedding_config.clear_chat_button",
    descriptionKey: "model.embedding_config.clear_chat_description",
    destructive: true,
    keywords: ["clear", "chat", "vectors", "delete"]
  },
  {
    id: "clear-all-vectors",
    sectionId: "vector-db",
    labelKey: "model.embedding_config.clear_all_button",
    descriptionKey: "model.embedding_config.clear_all_description",
    destructive: true,
    keywords: ["clear", "all", "vectors", "delete", "wipe"]
  },
  {
    id: "rebuild-embeddings",
    focusId: "embeddings-model-select",
    sectionId: "vector-db",
    labelKey: "settings.context.embedding_health.action",
    keywords: ["rebuild", "reindex", "embeddings", "health"]
  },
  {
    id: "rebuild-keyword-index",
    sectionId: "vector-db",
    labelKey: "settings.embeddings.rebuild_index.button",
    descriptionKey: "settings.embeddings.rebuild_index.description",
    advanced: true,
    keywords: ["rebuild", "keyword", "index"]
  },
  {
    id: "embeddings-storage-stats",
    sectionId: "vector-db",
    labelKey: "model.embedding_config.storage_stats_title",
    searchKeys: [
      "model.embedding_config.total_vectors",
      "model.embedding_config.storage_used",
      "model.embedding_config.cache"
    ],
    keywords: ["storage statistics", "vectors", "cache", "usage"]
  },
  {
    id: "bundled-embeddings",
    sectionId: "embeddings-model",
    labelKey: "settings.embeddings.bundled.title",
    descriptionKey: "settings.embeddings.bundled.offer",
    searchKeys: [
      "settings.embeddings.bundled.migrate",
      "settings.embeddings.bundled.keep"
    ],
    aliases: ["ONNX", "MiniLM", "offline embeddings"]
  },
  {
    id: "bundled-workers",
    sectionId: "embeddings-model",
    labelKey: "settings.embeddings.bundled.workers",
    descriptionKey: "settings.embeddings.bundled.workers_help",
    storageKey: STORAGE_KEYS.EMBEDDINGS.BUNDLED_WORKERS,
    keywords: ["workers", "speed", "memory", "parallel", "indexing"]
  },
  {
    id: "embeddings-model-select",
    sectionId: "embeddings-model",
    labelKey: "settings.embeddings.model_select.label",
    descriptionKey: "settings.embeddings.model_select.description",
    advanced: true,
    keywords: ["embedding model", "model", "select"]
  },
  {
    id: "embeddings-show-advanced-models",
    sectionId: "embeddings-model",
    labelKey: "settings.embeddings.model_select.show_advanced_label",
    descriptionKey:
      "settings.embeddings.model_select.show_advanced_description",
    advanced: true,
    keywords: ["advanced", "models", "show"]
  },
  {
    id: "embeddings-batch-size",
    sectionId: "embeddings-generation",
    advanced: true,
    labelKey: "model.embedding_config.batch_size_label",
    descriptionKey: "model.embedding_config.batch_size_description",
    keywords: ["batch size", "generation"],
    aliases: ["embedding batch", "parallel embeddings"]
  },
  {
    id: "embeddings-enable-caching",
    sectionId: "embeddings-generation",
    advanced: true,
    labelKey: "model.embedding_config.enable_caching_label",
    descriptionKey: "model.embedding_config.enable_caching_description",
    keywords: ["cache", "caching"],
    aliases: ["embedding cache", "cache embeddings"]
  },
  {
    id: "embeddings-feedback-enabled",
    sectionId: "embeddings-feedback",
    advanced: true,
    labelKey: "model.embedding_config.feedback_enable_label",
    descriptionKey: "model.embedding_config.feedback_enable_description",
    keywords: ["feedback", "learning"],
    aliases: ["chunk feedback", "retrieval feedback"]
  },
  {
    id: "embeddings-show-retrieved-chunks",
    sectionId: "embeddings-feedback",
    advanced: true,
    labelKey: "model.embedding_config.feedback_show_chunks_label",
    descriptionKey: "model.embedding_config.feedback_show_chunks_description",
    keywords: ["chunks", "retrieved", "feedback"],
    aliases: ["chunks", "source chunks", "RAG sources"]
  },
  {
    id: "embeddings-feedback-clear",
    sectionId: "embeddings-feedback",
    advanced: true,
    labelKey: "model.embedding_config.feedback_clear_button",
    destructive: true,
    keywords: ["clear", "feedback", "delete"]
  },
  {
    id: "embeddings-test-generation",
    sectionId: "embeddings-test",
    advanced: true,
    labelKey: "settings.embeddings.test_generation.button",
    descriptionKey: "settings.embeddings.test_generation.description",
    keywords: ["test", "generation", "diagnostic"]
  },
  {
    id: "embeddings-test-search",
    sectionId: "embeddings-test",
    advanced: true,
    labelKey: "settings.embeddings.test_search.title",
    descriptionKey: "settings.embeddings.test_search.description",
    searchKeys: ["settings.embeddings.test_search.placeholder"],
    aliases: ["semantic search", "test search", "search files"],
    keywords: ["search", "semantic", "uploaded files", "query"]
  }
] satisfies SettingsEntryDefinition[]
