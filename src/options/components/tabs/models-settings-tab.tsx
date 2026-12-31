import { SectionStack } from "@/components/layout"
import { ModelManagementCard } from "@/features/model/components/model-management-card"
import { ModelSettingsForm } from "@/features/model/components/model-settings-form"
import {
  ProviderSettings,
  type ProviderSettingsRoute
} from "@/features/model/components/provider-settings"
import { MODEL_CONFIGURATION } from "@/features/settings/registry/models"

export default function ModelsSettingsTab({
  route
}: {
  route: ProviderSettingsRoute
}) {
  const parameter = MODEL_CONFIGURATION.find(
    (entry) => entry.id === route.focusId
  )
  return (
    <SectionStack>
      <ProviderSettings route={route} />
      <ModelSettingsForm missingModelFocusId={parameter?.id} />
      <ModelManagementCard />
    </SectionStack>
  )
}
