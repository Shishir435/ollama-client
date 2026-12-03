import { SectionStack } from "@/components/layout"
import { ContentExtractionSettings } from "@/features/model/components/content-extraction-settings"

export default function BrowserSettingsTab({
  activeFocusId
}: {
  activeFocusId: string | null
}) {
  return (
    <SectionStack>
      <ContentExtractionSettings activeFocusId={activeFocusId} />
    </SectionStack>
  )
}
