import { type ReactNode, type Ref, useContext } from "react"
import { useTranslation } from "react-i18next"
import { FileUploadButton } from "@/features/file-upload/components/file-upload-button"
import { ModelMenu } from "@/features/model/components/model-menu"
import { ReasoningEffortMenu } from "@/features/model/components/reasoning-effort-menu"
import { useConnectionHealth } from "@/features/model/hooks/use-connection-health"
import type { FileProcessingState } from "@/lib/file-processors/types"
import type { ImageAttachment } from "@/types"
import { ChatModelMenuContext } from "../chat-model-menu-provider"
import { ContextSettingsMenu } from "./context-settings-menu"
import { DestinationIndicator } from "./destination-indicator"
import { VoiceInputButton } from "./voice-input-button"

export interface ChatInputToolbarProps {
  capacity?: ReactNode
  contextTriggerRef?: Ref<HTMLButtonElement>
  isLoading: boolean
  onFilesSelected: (files: FileList) => void
  processingStates?: FileProcessingState[]
  /** Remove a staged file (Context sheet's inline attachment list). */
  onRemoveFile?: (file: File) => void
  acceptImages?: boolean
  /** Staged images, shown in the same attachment view as files. */
  images?: ImageAttachment[]
  onRemoveImage?: (imageId: string) => void
  /** Capture the visible tab as an image (E1; shown only when enabled). */
  onCaptureScreenshot?: () => void
  showScreenshot?: boolean
}

export const ChatInputToolbar = ({
  capacity,
  contextTriggerRef,
  isLoading,
  onFilesSelected,
  processingStates = [],
  onRemoveFile,
  acceptImages = false,
  images = [],
  onRemoveImage,
  onCaptureScreenshot,
  showScreenshot = false
}: ChatInputToolbarProps) => {
  const { t } = useTranslation()
  const modelMenu = useContext(ChatModelMenuContext)
  const health = useConnectionHealth()
  const successfulStates = processingStates.filter(
    (s) => s.status === "success"
  )
  const attachmentCount = successfulStates.length + images.length

  return (
    <div className="absolute bottom-1 left-1 right-1 flex items-center justify-between gap-0.5 rounded-control bg-surface-composer p-1 @sm:gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        <div className="flex min-w-0 shrink items-center">
          <ModelMenu
            triggerRef={modelMenu?.triggerRef}
            showStatusPopup={false}
            /** Shown here, where either is fixed; other pickers skip the check. */
            health={health}
            tooltipTextContent={t("chat.input.switch_model")}
          />
        </div>

        <DestinationIndicator />

        <ReasoningEffortMenu />

        <ContextSettingsMenu
          triggerRef={contextTriggerRef}
          attachmentCount={attachmentCount}
          onFilesSelected={onFilesSelected}
          disabled={isLoading}
          acceptImages={acceptImages}
          processingStates={processingStates}
          onRemoveFile={onRemoveFile}
          images={images}
          onRemoveImage={onRemoveImage}
          onCaptureScreenshot={onCaptureScreenshot}
          showScreenshot={showScreenshot}
        />
      </div>

      {/*
        Attach and dictate sit in the row, not behind the Context sheet: the
        sheet covers the composer, so a live transcript was invisible while
        it was open, and closing it ended the dictation.
      */}
      <div className="flex shrink-0 items-center gap-0.5">
        {capacity}
        <FileUploadButton
          onFilesSelected={onFilesSelected}
          disabled={isLoading}
          acceptImages={acceptImages}
        />
        <VoiceInputButton disabled={isLoading} />
      </div>
    </div>
  )
}
