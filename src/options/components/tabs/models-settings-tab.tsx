import { SectionStack } from "@/components/layout"
import { ModelManagementCard } from "@/features/model/components/model-management-card"
import { ModelSettingsForm } from "@/features/model/components/model-settings-form"
import {
  ProviderSettings,
  type ProviderSettingsRoute
} from "@/features/model/components/provider-settings"
import { MODEL_CONFIGURATION } from "@/features/settings/registry/models"
import type { SettingsTab } from "@/features/settings/settings-registry"

export default function ModelsSettingsTab({
  route,
  navigateTo
}: {
  route: ProviderSettingsRoute
  navigateTo: (tab: SettingsTab, focusId: string) => void
}) {
  const parameter = MODEL_CONFIGURATION.find(
    (entry) => entry.id === route.focusId
  )
  return (
    <SectionStack>
      <ProviderSettings
        route={route}
        onOpenWebSearch={() => navigateTo("web", "web-search-provider")}
      />
      <ModelSettingsForm missingModelFocusId={parameter?.id} />
      <ModelManagementCard />
    </SectionStack>
  )
}
