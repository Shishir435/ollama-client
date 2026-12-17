import { SectionStack } from "@/components/layout"
import { ContextSettings } from "@/features/context/components/context-settings"
import DocumentLibrary from "@/features/knowledge/components/document-library"
import { EmbeddingSettings } from "@/features/model/components/embedding-settings"
import { getSettingsEntrySectionId } from "@/features/settings/settings-registry"

/** Registry sections rendered inside the collapsed "Saved knowledge" group. */
const EMBEDDING_SECTIONS = new Set([
  "embeddings-model",
  "embeddings-generation",
  "embeddings-feedback",
  "embeddings-test",
  "embedding-limits",
  "vector-db"
])

export default function KnowledgeSettingsTab({
  activeFocusId
}: {
  activeFocusId: string | null
}) {
  return (
    <SectionStack>
      <DocumentLibrary />
      <ContextSettings />
      <EmbeddingSettings
        forceOpen={EMBEDDING_SECTIONS.has(
          getSettingsEntrySectionId(activeFocusId) ?? ""
        )}
      />
    </SectionStack>
  )
}
