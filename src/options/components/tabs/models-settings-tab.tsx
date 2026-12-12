import { SectionStack } from "@/components/layout"
import { ModelManagementCard } from "@/features/model/components/model-management-card"
import { ModelSettingsForm } from "@/features/model/components/model-settings-form"
import { ProviderSettings } from "@/features/model/components/provider-settings"
import { MODEL_CONFIGURATION } from "@/features/settings/registry/models"

export default function ModelsSettingsTab({
  activeFocusId
}: {
  activeFocusId: string | null
}) {
  const parameter = MODEL_CONFIGURATION.find(
    (entry) => entry.id === activeFocusId
  )
  return (
    <SectionStack>
      <ProviderSettings activeFocusId={activeFocusId} />
      <ModelSettingsForm missingModelFocusId={parameter?.id} />
      <ModelManagementCard />
    </SectionStack>
  )
}
